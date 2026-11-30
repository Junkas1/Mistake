// Mistake liderlik tablosu API'si (Deno + Deno KV)
// Çalıştırma: deno task start   |   Ortam değişkeni: ALLOWED_ORIGIN (örn. https://kullanici.github.io)

const db = await Deno.openKv();
const ORIGIN = Deno.env.get("ALLOWED_ORIGIN") ?? "*";
const MAX_NICK = 16; // istemciyle aynı
const SESSION_TTL_MS = 3 * 60 * 60 * 1000;

const cors = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors } });

// IP başına dakikalık istek sınırı
async function limited(ip: string, name: string, max: number): Promise<boolean> {
  const key = ["rl", name, ip, Math.floor(Date.now() / 60000)];
  const cur = await db.get<number>(key);
  const n = (cur.value ?? 0) + 1;
  await db.atomic().check(cur).set(key, n, { expireIn: 120_000 }).commit();
  return n > max;
}

// Oyunun kurallarından çıkan üst sınırlar (client: aşama hedefi 10, +2 / aşama; kelime başı puan = floor(10*hız))
function plausible(skor: number, errors: number, level: number, elapsedSec: number): boolean {
  const done = 10 * (level - 1) + (level - 1) * (level - 2); // tamamlanan aşamalardaki kelime sayısı
  const maxWords = done + 9 + 2 * (level - 1);               // + mevcut aşamada yarım kalanlar
  const perWord = Math.floor(10 + 0.5 * errors) + 1;
  if (skor > maxWords * perWord) return false;
  const needed = Math.max(done, Math.ceil(skor / perWord));
  // kelimeler en fazla ~0,9 sn'de bir doğar; ağ gecikmesi için pay bırakıldı
  return elapsedSec >= (needed - 1) * 0.8 - 2;
}

async function newSession() {
  const id = crypto.randomUUID();
  await db.set(["session", id], { t: Date.now() }, { expireIn: SESSION_TTL_MS });
  return json({ id });
}

async function saveScore(req: Request) {
  const d = await req.json().catch(() => null);
  const nick = typeof d?.nick === "string" ? d.nick.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, MAX_NICK) : "";
  const int = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
  if (!nick || !int(d.skor, 1, 10_000_000) || !int(d.errors ?? 0, 0, 100_000) || !int(d.level ?? 1, 1, 500) ||
      typeof d.playerId !== "string" || d.playerId.length < 8 || d.playerId.length > 64 || typeof d.sessionId !== "string") {
    return json({ success: false, message: "Geçersiz veri." }, 400);
  }
  const sKey = ["session", d.sessionId];
  const session = await db.get<{ t: number }>(sKey);
  if (!session.value) return json({ success: false, message: "Oyun oturumu geçersiz veya süresi dolmuş." }, 400);
  if (!plausible(d.skor, d.errors ?? 0, d.level ?? 1, (Date.now() - session.value.t) / 1000)) {
    return json({ success: false, message: "Skor doğrulanamadı." }, 400);
  }
  // oturum tek kullanımlık
  if (!(await db.atomic().check(session).delete(sKey).commit()).ok) {
    return json({ success: false, message: "Oturum zaten kullanıldı." }, 409);
  }
  // oyuncu başına tek kayıt (en iyi skor)
  const pKey = ["player", d.playerId];
  const prev = await db.get<{ skor: number }>(pKey);
  if (prev.value && prev.value.skor >= d.skor) {
    return json({ success: true, improved: false, message: "Daha yüksek bir skorun zaten kayıtlı." });
  }
  const rec = { nick, skor: d.skor, errors: d.errors ?? 0, level: d.level ?? 1, tarih: Date.now() };
  const op = db.atomic().check(prev).set(pKey, rec).set(["lb", -d.skor, d.playerId], rec);
  if (prev.value) op.delete(["lb", -prev.value.skor, d.playerId]);
  const ok = (await op.commit()).ok;
  return json({ success: ok, improved: ok, message: ok ? "Kayıt başarılı." : "Kayıt başarısız, tekrar dene." }, ok ? 200 : 409);
}

async function getScores() {
  const out = [];
  for await (const e of db.list<{ nick: string; skor: number; errors: number; level: number; tarih: number }>({ prefix: ["lb"] }, { limit: 100 })) {
    out.push(e.value);
  }
  return json(out);
}

Deno.serve(async (req, info) => {
  const { pathname } = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? (info.remoteAddr as Deno.NetAddr).hostname;
  try {
    if (req.method === "GET" && pathname === "/scores") {
      return (await limited(ip, "get", 60)) ? json({ message: "Çok fazla istek." }, 429) : await getScores();
    }
    if (req.method === "POST" && pathname === "/session") {
      return (await limited(ip, "session", 20)) ? json({ message: "Çok fazla istek." }, 429) : await newSession();
    }
    if (req.method === "POST" && pathname === "/score") {
      return (await limited(ip, "score", 10)) ? json({ message: "Çok fazla istek." }, 429) : await saveScore(req);
    }
  } catch (err) {
    console.error(err);
    return json({ success: false, message: "Sunucu hatası." }, 500);
  }
  return json({ message: "Bulunamadı." }, 404);
});
