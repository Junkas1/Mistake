// Mistake leaderboard API — Cloudflare Workers + D1
// Routes: GET /scores, POST /session, POST /score

const MAX_NICK = 16;
const SESSION_TTL_MS = 3 * 60 * 60 * 1000;

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function json(data, status, env) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders(env) },
  });
}

async function limited(db, ip, name, max) {
  const now = Date.now();
  const key = name + ":" + ip + ":" + Math.floor(now / 60000);
  const result = await db.prepare(
    `INSERT INTO rate_limits (rate_key, request_count, expires_at)
     VALUES (?, 1, ?)
     ON CONFLICT(rate_key) DO UPDATE SET
       request_count = CASE WHEN rate_limits.expires_at <= ? THEN 1 ELSE rate_limits.request_count + 1 END,
       expires_at = excluded.expires_at
     RETURNING request_count`
  ).bind(key, now + 120000, now).first();
  return Number(result?.request_count || 0) > max;
}

function plausible(skor, errors, level, elapsedSec) {
  const done = 10 * (level - 1) + (level - 1) * (level - 2);
  const maxWords = done + 9 + 2 * (level - 1);
  const perWord = Math.floor(10 + 0.5 * errors) + 1;
  if (skor > maxWords * perWord) return false;
  const needed = Math.max(done, Math.ceil(skor / perWord));
  return elapsedSec >= (needed - 1) * 0.8 - 2;
}

async function newSession(env) {
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO sessions (id, created_at, expires_at) VALUES (?, ?, ?)"
  ).bind(id, now, now + SESSION_TTL_MS).run();
  return json({ id }, 200, env);
}

async function saveScore(request, env) {
  const d = await request.json().catch(() => null);
  const nick = typeof d?.nick === "string"
    ? d.nick.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, MAX_NICK)
    : "";
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

  if (!nick ||
      !int(d?.skor, 1, 10000000) ||
      !int(d?.errors ?? 0, 0, 100000) ||
      !int(d?.level ?? 1, 1, 500) ||
      typeof d?.playerId !== "string" || d.playerId.length < 8 || d.playerId.length > 64 ||
      typeof d?.sessionId !== "string") {
    return json({ success: false, message: "Geçersiz veri." }, 400, env);
  }

  const now = Date.now();
  const session = await env.DB.prepare(
    "SELECT created_at, expires_at FROM sessions WHERE id = ?"
  ).bind(d.sessionId).first();

  if (!session || session.expires_at <= now) {
    return json({ success: false, message: "Oyun oturumu geçersiz veya süresi dolmuş." }, 400, env);
  }

  if (!plausible(d.skor, d.errors ?? 0, d.level ?? 1, (now - session.created_at) / 1000)) {
    return json({ success: false, message: "Skor doğrulanamadı." }, 400, env);
  }

  // Consume the session exactly once.
  const consumed = await env.DB.prepare(
    "DELETE FROM sessions WHERE id = ? AND expires_at > ?"
  ).bind(d.sessionId, now).run();

  if (!consumed.meta || consumed.meta.changes !== 1) {
    return json({ success: false, message: "Oturum zaten kullanıldı veya süresi doldu." }, 409, env);
  }

  const previous = await env.DB.prepare(
    "SELECT skor FROM player_scores WHERE player_id = ?"
  ).bind(d.playerId).first();

  if (previous && previous.skor >= d.skor) {
    return json({ success: true, improved: false, message: "Daha yüksek bir skorun zaten kayıtlı." }, 200, env);
  }

  await env.DB.prepare(
    `INSERT INTO player_scores (player_id, nick, skor, errors, level, tarih)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(player_id) DO UPDATE SET
       nick = excluded.nick,
       skor = excluded.skor,
       errors = excluded.errors,
       level = excluded.level,
       tarih = excluded.tarih
     WHERE excluded.skor > player_scores.skor`
  ).bind(d.playerId, nick, d.skor, d.errors ?? 0, d.level ?? 1, now).run();

  return json({ success: true, improved: true, message: "Kayıt başarılı." }, 200, env);
}

async function getScores(env) {
  const result = await env.DB.prepare(
    "SELECT nick, skor, errors, level, tarih FROM player_scores ORDER BY skor DESC, tarih ASC LIMIT 100"
  ).all();
  return json(result.results || [], 200, env);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    try {
      if (request.method === "GET" && url.pathname === "/scores") {
        if (await limited(env.DB, ip, "get", 60)) return json({ message: "Çok fazla istek." }, 429, env);
        return await getScores(env);
      }
      if (request.method === "POST" && url.pathname === "/session") {
        if (await limited(env.DB, ip, "session", 20)) return json({ message: "Çok fazla istek." }, 429, env);
        return await newSession(env);
      }
      if (request.method === "POST" && url.pathname === "/score") {
        if (await limited(env.DB, ip, "score", 10)) return json({ message: "Çok fazla istek." }, 429, env);
        return await saveScore(request, env);
      }
      return json({ message: "Bulunamadı." }, 404, env);
    } catch (error) {
      console.error("Mistake API error:", error);
      return json({ success: false, message: "Sunucu hatası." }, 500, env);
    }
  },
};
