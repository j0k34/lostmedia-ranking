import { readFile, writeFile } from 'node:fs/promises';

const FORUM = 'https://lostmedia.forumpolish.com';
const NA_STRONE = 25;
const ROTACJA_MIN = 12;
const CYKL_GODZIN = 20;
const LIMIT = 45;
const WAZNOSC = 4 * 24 * 3600 * 1000;
const TOP = 10;
const WAGA_SZACUNKU = 5;
const WERSJA = 2;

const czekaj = (ms) => new Promise((r) => setTimeout(r, ms));

async function pobierz(sciezka) {
  for (let proba = 0; proba < 3; proba++) {
    try {
      const odp = await fetch(FORUM + sciezka, { headers: { 'User-Agent': 'lostmedia-ranking' } });
      if (odp.ok) {
        await czekaj(350);
        return await odp.text();
      }
    } catch (e) {}
    await czekaj(2000 * (proba + 1));
  }
  return null;
}

function tekst(html) {
  return html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").trim();
}

function linkiForow(html) {
  return [...new Set([...html.matchAll(/href="(\/f\d+(?:p\d+)?-[^"#?]*)"/g)].map((m) => m[1]))];
}

function tematyZListy(html) {
  const wynik = [];
  for (const wiersz of html.split(/<tr[\s>]/).slice(1)) {
    const t = wiersz.match(/class="topictitle" href="(\/t(\d+)-[^"#?]*)"/);
    if (!t) continue;
    const ost = wiersz.match(/href="(\/t\d+(?:p\d+)?-[^"#?]*)#(\d+)"/);
    const komorki = [...wiersz.matchAll(/class="postdetails">\s*(\d+)\s*</g)].map((m) => +m[1]);
    wynik.push({ url: t[1], id: t[2], ost: ost ? +ost[2] : 0, ostUrl: ost ? ost[1] : t[1], odp: komorki.length ? komorki[0] : 0 });
  }
  return wynik;
}

function strony(temat) {
  const ile = Math.max(1, Math.ceil((temat.odp + 1) / NA_STRONE));
  const lista = [temat.url];
  for (let i = 1; i < ile; i++) lista.push(temat.url.replace(/^\/t(\d+)-/, '/t$1p' + i * NA_STRONE + '-'));
  return lista;
}

function autorzy(html) {
  const wynik = [];
  const zbanowane = new Set([...html.matchAll(/id="hidden-title--(\d+)"/g)].map((m) => m[1]));
  for (const post of html.split('class="post post--').slice(1)) {
    const id = (post.match(/^(\d+)/) || [])[1];
    const nick = post.match(/class="name">[\s\S]*?<strong>([\s\S]*?)<\/strong>/);
    const profil = post.match(/poster-profile">([\s\S]*?)<\/td>/);
    if (!nick || !profil) continue;
    const n = tekst(nick[1]);
    const p = profil[1];
    const pole = (nazwa) => {
      const m = p.match(new RegExp(nazwa + '<\\/span>\\s*:\\s*<\\/span>\\s*([\\d\\s]+)'));
      return m ? parseInt(m[1].replace(/\s/g, ''), 10) || 0 : null;
    };
    const szacunek = pole('Szacunek');
    const ranga = tekst(p.split(/<br\s*\/?>/i)[0]);
    if (!n || szacunek === null) continue;
    let av = '';
    for (const img of p.matchAll(/<img\b[^>]*>/g)) {
      const src = (img[0].match(/src="([^"]+)"/) || [])[1];
      if (src && /max-width/.test(img[0])) { av = src; break; }
    }
    wynik.push({ nick: n, szacunek, gb: pole('GB pamięci') || 0, posty: pole('Posts') || pole('Posty') || 0, av, ban: zbanowane.has(id), spamer: ranga === 'Spamer' });
  }
  return wynik;
}

async function main() {
  let stan = { tematy: {}, kursor: 0, uzytkownicy: {} };
  try { stan = JSON.parse(await readFile('stan.json', 'utf8')); } catch (e) {}
  if (stan.wersja !== WERSJA) {
    stan.tematy = {};
    stan.wersja = WERSJA;
  }
  const teraz = Date.now();
  const start = stan.tematy && Object.keys(stan.tematy).length === 0;

  const kolejka = ['/'];
  const odwiedzone = new Set();
  const tematy = new Map();
  while (kolejka.length) {
    const u = kolejka.shift();
    if (odwiedzone.has(u)) continue;
    odwiedzone.add(u);
    const html = await pobierz(u);
    if (!html) continue;
    for (const f of linkiForow(html)) if (!odwiedzone.has(f)) kolejka.push(f);
    for (const t of tematyZListy(html)) tematy.set(t.url, t);
  }
  if (!tematy.size) throw new Error('Brak tematów');

  const doPobrania = new Set();
  for (const t of tematy.values()) {
    const stary = stan.tematy[t.url];
    if (start) strony(t).forEach((s) => doPobrania.add(s));
    else if (!stary || stary.ost !== t.ost) doPobrania.add(t.ostUrl);
  }
  const wszystkie = [...tematy.values()].flatMap(strony);
  const rotacja = Math.max(ROTACJA_MIN, Math.ceil(wszystkie.length / CYKL_GODZIN));
  let kursor = (stan.kursor || 0) % wszystkie.length;
  for (let i = 0; i < rotacja && wszystkie.length; i++) {
    doPobrania.add(wszystkie[kursor]);
    kursor = (kursor + 1) % wszystkie.length;
  }

  const lista = [...doPobrania].slice(0, start ? Infinity : LIMIT + rotacja);
  const pobrane = new Set();
  for (const s of lista) {
    const html = await pobierz(s);
    if (!html) continue;
    pobrane.add(s);
    for (const a of autorzy(html)) stan.uzytkownicy[a.nick] = { ...a, widziany: teraz };
  }

  const noweTematy = {};
  for (const t of tematy.values()) {
    const stary = stan.tematy[t.url];
    const sprawdzony = start || pobrane.has(t.ostUrl) || (stary && stary.ost === t.ost);
    noweTematy[t.url] = { ost: sprawdzony ? t.ost : (stary ? stary.ost : 0) };
  }
  stan.tematy = noweTematy;
  stan.kursor = kursor;
  for (const [nick, u] of Object.entries(stan.uzytkownicy)) if (teraz - u.widziany > WAZNOSC) delete stan.uzytkownicy[nick];

  const top = Object.values(stan.uzytkownicy)
    .filter((u) => !u.ban && !u.spamer)
    .sort((a, b) => (b.gb + WAGA_SZACUNKU * b.szacunek) - (a.gb + WAGA_SZACUNKU * a.szacunek) || b.szacunek - a.szacunek || b.posty - a.posty)
    .slice(0, TOP)
    .map(({ nick, szacunek, gb, av }) => ({ nick, szacunek, gb, av }));

  await writeFile('stan.json', JSON.stringify(stan) + '\n');
  await writeFile('ranking.json', JSON.stringify({ aktualizacja: new Date(teraz).toISOString(), top }, null, 2) + '\n');
  console.log('Tematy: ' + tematy.size + ', pobrane strony: ' + lista.length + ', osoby: ' + Object.keys(stan.uzytkownicy).length);
}

main().catch((e) => { console.error(e); process.exit(1); });
