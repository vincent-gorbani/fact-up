// Pulls the newest uploads from the channel's public YouTube feed into videos.json.
// The feed holds only the latest 15, so older entries already saved are kept.
import { readFile, writeFile, mkdir, access } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = async f => JSON.parse(await readFile(new URL(f, root), "utf8"));
const wait = s => new Promise(done => setTimeout(done, s * 1000));
const get = async (url, tries = 3) => {
  const r = await fetch(url, { headers: { "accept-language": "en", "user-agent": "youtube-site-updater/1.0" } });
  if (r.status === 429 && tries > 1) {
    await wait(Math.min(Number(r.headers.get("retry-after")) || 20, 60) + 1);
    return get(url, tries - 1);
  }
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r;
};

const { channel } = await read("site.json");
if (!channel) {
  console.log("No channel set in site.json yet, nothing to update.");
  process.exit(0);
}

async function channelId(c) {
  const direct = c.match(/UC[\w-]{22}/);
  if (direct) return direct[0];
  const url = c.startsWith("http") ? c : `https://www.youtube.com/@${c.replace(/^@/, "")}`;
  const html = await (await get(url)).text();
  const found = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/)
    ?? html.match(/"externalId":"(UC[\w-]{22})"/);
  if (!found) throw new Error(`Could not find a channel at ${url}`);
  return found[1];
}

const decode = s => s
  .replace(/&#(x?)([\da-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

const id = await channelId(channel);
const xml = await (await get(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`)).text();
const fresh = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
  const pick = re => decode(e.match(re)?.[1] ?? "");
  return {
    id: pick(/<yt:videoId>([\w-]+)</),
    title: pick(/<title>([\s\S]*?)<\/title>/),
    text: pick(/<media:description>([\s\S]*?)<\/media:description>/),
    published: pick(/<published>(.*?)</),
    short: /<link[^>]+\/shorts\//.test(e)
  };
}).filter(v => v.id);
if (!fresh.length) {
  console.log("The feed has no videos yet, so nothing changed.");
  process.exit(0);
}

await mkdir(new URL("thumbs/", root), { recursive: true });
for (const v of fresh) {
  const file = new URL(`thumbs/${v.id}.jpg`, root);
  if (await access(file).then(() => true, () => false)) continue;
  for (const size of ["maxresdefault", "mqdefault"]) {
    try {
      const r = await get(`https://i.ytimg.com/vi/${v.id}/${size}.jpg`);
      await writeFile(file, Buffer.from(await r.arrayBuffer()));
      break;
    } catch (e) { console.warn(e.message); }
  }
}

const all = new Map((await read("videos.json")).map(v => [v.id, v]));
for (const v of fresh) all.set(v.id, v);
const list = [...all.values()].sort((a, b) => b.published.localeCompare(a.published));
await writeFile(new URL("videos.json", root), JSON.stringify(list, null, 2) + "\n");
console.log(`${list.length} videos saved, newest: ${list[0].title}`);

// Top 10: rank the videos by how often people read about their topic on Wikipedia
// over the last 30 days. Redone once a day, or when there is a new video.
// The topic is the first word or pair of words in the title with its own article.
// topics.json can name a better one for a video: { "videoId": "Octopus" }.
const today = new Date().toISOString().slice(0, 10);
const fixed = await read("topics.json");
const key = JSON.stringify([list.map(v => v.id), fixed]);
const old = await read("top.json");
if (old.updated !== today || old.key !== key) {
  try {
    const tries = new Map(list.map(v => [v.id, fixed[v.id] ? [fixed[v.id]] : guesses(v.title)]));
    const pages = await lookUp([...new Set([...tries.values()].flat())]);
    const ranked = list.flatMap(v => {
      const page = tries.get(v.id).map(t => pages.get(t)).find(Boolean);
      return page ? [{ id: v.id, ...page }] : [];
    }).sort((a, b) => b.reads - a.reads);
    const seen = new Set();
    const items = ranked.filter(x => !seen.has(x.topic) && seen.add(x.topic)).slice(0, 10);
    await writeFile(new URL("top.json", root), JSON.stringify({ updated: today, key, items }, null, 2) + "\n");
    console.log(`Top ${items.length} ranked`);
  } catch (e) { console.warn(`Kept the old top 10: ${e.message}`); }
}

function guesses(title) {
  const skip = new Set(("a an the this that these those why how what when where who which is are was were be do does did can can't "
    + "cannot could will would should has have had of in on at to for from by with without than and or not no never always almost "
    + "you your we our they their it its i my he his she her there here some all most more every only just ever really about into "
    + "biggest largest smallest fastest oldest best top facts fact shorts one two three four five six seven eight nine ten").split(" "));
  const words = title.replace(/#\S+/g, "").replaceAll("\u2019", "'").split(/[^\p{L}\p{N}'-]+/u).filter(Boolean);
  const good = w => w && !skip.has(w.toLowerCase()) && !/^\d+$/.test(w);
  const cap = t => t[0].toUpperCase() + t.slice(1);
  return words.flatMap((w, i) => !good(w) ? [] : good(words[i + 1]) ? [cap(`${w} ${words[i + 1]}`), cap(w)] : [cap(w)]).slice(0, 8);
}

// Returns title -> { topic, reads }, leaving out titles with no article and "may refer to" pages.
async function lookUp(titles) {
  const out = new Map();
  for (let i = 0; i < titles.length; i += 50) {
    const names = titles.slice(i, i + 50), to = new Map(), pages = new Map();
    let more = {};
    do {
      const q = new URLSearchParams({ action: "query", format: "json", formatversion: "2", redirects: "1", titles: names.join("|"),
        prop: "pageviews|pageprops", pvipdays: "30", ppprop: "disambiguation", ...more });
      const r = await (await get(`https://en.wikipedia.org/w/api.php?${q}`)).json();
      if (r.error) throw new Error(r.error.info);
      for (const x of [...(r.query?.normalized ?? []), ...(r.query?.redirects ?? [])]) to.set(x.from, x.to);
      for (const x of r.query?.pages ?? []) pages.set(x.title, { ...pages.get(x.title), ...x });
      more = r.continue;
    } while (more);
    for (const name of names) {
      let t = name;
      for (let n = 0; to.has(t) && n < 5; n++) t = to.get(t);
      const x = pages.get(t);
      if (x?.pageviews && !x.missing && !x.pageprops)
        out.set(name, { topic: t, reads: Object.values(x.pageviews).reduce((a, b) => a + (b ?? 0), 0) });
    }
  }
  return out;
}
