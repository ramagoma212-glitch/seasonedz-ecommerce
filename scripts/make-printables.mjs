// Milestone 213: draws the free sheets offered on /free-printables and
// writes each one as an A4 PDF plus a small preview image to
// public/printables/. Everything is original artwork drawn below, none of
// it taken from the paid books. Run by hand after changing a sheet:
//   node scripts/make-printables.mjs
// (uses the Chromium that the smoke tests already install).
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const OUT = fileURLToPath(new URL("../public/printables/", import.meta.url));

const star = (cx, cy, r) =>
  `<polygon points="${Array.from({ length: 10 }, (_, i) => {
    const radius = i % 2 ? r * 0.45 : r;
    const angle = (Math.PI / 5) * i - Math.PI / 2;
    return `${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy + radius * Math.sin(angle)).toFixed(1)}`;
  }).join(" ")}"/>`;
const heart = (cx, cy, s) => `<path d="M${cx} ${cy + s} C${cx - s * 1.9} ${cy - s * 0.2} ${cx - s * 0.9} ${cy - s * 1.5} ${cx} ${cy - s * 0.5} C${cx + s * 0.9} ${cy - s * 1.5} ${cx + s * 1.9} ${cy - s * 0.2} ${cx} ${cy + s}Z"/>`;
const balloon = (cx, cy, s) => `<ellipse cx="${cx}" cy="${cy - s * 0.2}" rx="${s * 0.75}" ry="${s * 0.95}"/><path d="M${cx - 4} ${cy + s * 0.9} L${cx + 4} ${cy + s * 0.9} L${cx} ${cy + s * 0.75}Z M${cx} ${cy + s * 0.9} q8 10 0 20"/>`;
const leaf = (cx, cy, s) => `<path d="M${cx - s} ${cy + s * 0.5} C${cx - s * 0.6} ${cy - s} ${cx + s * 0.6} ${cy - s} ${cx + s} ${cy - s * 0.5} C${cx + s * 0.6} ${cy + s} ${cx - s * 0.6} ${cy + s} ${cx - s} ${cy + s * 0.5}Z M${cx - s} ${cy + s * 0.5} L${cx + s * 0.6} ${cy - s * 0.3}"/>`;
const fish = (cx, cy, s) => `<path d="M${cx - s} ${cy} C${cx - s * 0.4} ${cy - s * 0.9} ${cx + s * 0.4} ${cy - s * 0.7} ${cx + s * 0.6} ${cy} C${cx + s * 0.4} ${cy + s * 0.7} ${cx - s * 0.4} ${cy + s * 0.9} ${cx - s} ${cy}Z M${cx + s * 0.55} ${cy} L${cx + s * 1.1} ${cy - s * 0.5} L${cx + s * 1.1} ${cy + s * 0.5}Z"/><circle cx="${cx - s * 0.5}" cy="${cy - s * 0.15}" r="2.5" fill="#222"/>`;
const apple = (cx, cy, s) => `<path d="M${cx} ${cy - s * 0.5} C${cx - s * 1.1} ${cy - s} ${cx - s * 1.1} ${cy + s * 0.5} ${cx - s * 0.35} ${cy + s * 0.9} Q${cx} ${cy + s * 0.75} ${cx + s * 0.35} ${cy + s * 0.9} C${cx + s * 1.1} ${cy + s * 0.5} ${cx + s * 1.1} ${cy - s} ${cx} ${cy - s * 0.5}Z M${cx} ${cy - s * 0.5} Q${cx + 2} ${cy - s} ${cx + 8} ${cy - s * 1.15}"/>`;
const bookShape = (cx, cy, s) => `<path d="M${cx} ${cy - s * 0.5} Q${cx - s * 0.5} ${cy - s * 0.9} ${cx - s} ${cy - s * 0.6} V${cy + s * 0.6} Q${cx - s * 0.5} ${cy + s * 0.3} ${cx} ${cy + s * 0.7} Q${cx + s * 0.5} ${cy + s * 0.3} ${cx + s} ${cy + s * 0.6} V${cy - s * 0.6} Q${cx + s * 0.5} ${cy - s * 0.9} ${cx} ${cy - s * 0.5} V${cy + s * 0.7}"/>`;
const cat = (cx, cy, s) => `<path d="M${cx - s * 0.8} ${cy - s} L${cx - s * 0.35} ${cy - s * 0.65} Q${cx} ${cy - s * 0.75} ${cx + s * 0.35} ${cy - s * 0.65} L${cx + s * 0.8} ${cy - s} L${cx + s * 0.85} ${cy} Q${cx + s * 0.7} ${cy + s * 0.85} ${cx} ${cy + s * 0.9} Q${cx - s * 0.7} ${cy + s * 0.85} ${cx - s * 0.85} ${cy}Z M${cx - 5} ${cy + s * 0.2} h10 l-5 6Z M${cx} ${cy + s * 0.2 + 6} q-6 8 -12 3 M${cx} ${cy + s * 0.2 + 6} q6 8 12 3"/><circle cx="${cx - s * 0.35}" cy="${cy - s * 0.1}" r="3" fill="#222"/><circle cx="${cx + s * 0.35}" cy="${cy - s * 0.1}" r="3" fill="#222"/>`;
const drum = (cx, cy, s) => `<ellipse cx="${cx}" cy="${cy - s * 0.5}" rx="${s}" ry="${s * 0.35}"/><path d="M${cx - s} ${cy - s * 0.5} V${cy + s * 0.5} A${s} ${s * 0.35} 0 0 0 ${cx + s} ${cy + s * 0.5} V${cy - s * 0.5} M${cx - s} ${cy - s * 0.4} L${cx - s * 0.5} ${cy + s * 0.75} L${cx} ${cy - s * 0.15} L${cx + s * 0.5} ${cy + s * 0.75} L${cx + s} ${cy - s * 0.4}"/>`;
const egg = (cx, cy, s) => `<path d="M${cx} ${cy - s} C${cx + s * 0.7} ${cy - s} ${cx + s * 0.9} ${cy + s * 0.9} ${cx} ${cy + s * 0.9} C${cx - s * 0.9} ${cy + s * 0.9} ${cx - s * 0.7} ${cy - s} ${cx} ${cy - s}Z M${cx - s * 0.68} ${cy + s * 0.1} l${s * 0.23} -8 l${s * 0.23} 8 l${s * 0.23} -8 l${s * 0.23} 8 l${s * 0.23} -8 l${s * 0.2} 8"/>`;

// All drawings use a 700 wide grid that fills the printable width.
const svg = (height, body) => `<svg viewBox="0 0 700 ${height}" width="700" height="${height}" fill="none" stroke="#222" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

function tracing() {
  const rows = [["A", "a", "Apple", apple], ["B", "b", "Book", bookShape], ["C", "c", "Cat", cat], ["D", "d", "Drum", drum], ["E", "e", "Egg", egg]];
  return svg(
    840,
    rows
      .map(([upper, lower, word, draw], i) => {
        const y = i * 168;
        const trace = (x, letter) => `<text x="${x}" y="${y + 116}" font-family="Andika" font-size="104" text-anchor="middle" stroke="#777" stroke-width="2" stroke-dasharray="1 6">${letter}</text>`;
        const line = (ly, dash) => `<path d="M0 ${y + ly} H540" stroke="#bbb" stroke-width="1.2" ${dash ? 'stroke-dasharray="6 6"' : ""}/>`;
        return `${line(40)}${line(78, true)}${line(116)}${[50, 155].map((x) => trace(x, upper)).join("")}${[260, 345].map((x) => trace(x, lower)).join("")}${draw(620, y + 70, 42)}<text x="620" y="${y + 146}" font-family="Baloo 2" font-size="22" font-weight="700" text-anchor="middle" fill="#222" stroke="none">${word}</text><path d="M0 ${y + 160} H700" stroke="#eee" stroke-width="1"/>`;
      })
      .join("")
  );
}

function counting() {
  const rows = [["1", "fish", fish], ["2", "hearts", heart], ["3", "stars", star], ["4", "leaves", leaf], ["5", "balloons", balloon]];
  return svg(
    840,
    rows
      .map(([n, word, draw], i) => {
        const y = i * 168;
        const items = Array.from({ length: Number(n) }, (_, k) => draw(245 + k * 98, y + 68, word === "hearts" ? 27 : 36)).join("");
        return `<rect x="1" y="${y + 6}" width="698" height="150" rx="18" stroke="#ccc" stroke-width="1.5"/><text x="80" y="${y + 122}" font-family="Baloo 2" font-weight="700" font-size="130" text-anchor="middle" fill="#fff" stroke-width="6" paint-order="stroke">${n}</text>${items}<text x="205" y="${y + 144}" font-family="Baloo 2" font-size="20" font-weight="700" fill="#222" stroke="none">Colour ${n} ${word}</text>`;
      })
      .join("")
  );
}

function sundaySchool() {
  const lines = (y, count) => Array.from({ length: count }, (_, i) => `<path d="M24 ${y + i * 38} H676" stroke="#aaa" stroke-width="1.2"/>`).join("");
  const label = (y, text) => `<text x="24" y="${y}" font-family="Baloo 2" font-size="24" font-weight="700" fill="#222" stroke="none">${text}</text>`;
  return svg(
    840,
    `${label(26, "My name:")}<path d="M140 28 H676" stroke="#aaa" stroke-width="1.2"/>
     ${label(74, "Today's Bible story:")}<path d="M256 76 H676" stroke="#aaa" stroke-width="1.2"/>
     ${label(124, "Draw the part you remember best")}
     <rect x="24" y="140" width="652" height="350" rx="20"/>
     ${label(536, "One thing I learned")}${lines(580, 2)}
     ${label(664, "My prayer")}${lines(708, 3)}
     ${heart(60, 816, 15)}${star(140, 814, 20)}${heart(220, 816, 15)}${star(300, 814, 20)}${heart(380, 816, 15)}${star(460, 814, 20)}${heart(540, 816, 15)}${star(620, 814, 20)}`
  );
}

function mindful() {
  const ring = (count, body) => Array.from({ length: count }, (_, i) => `<g transform="rotate(${(360 / count) * i})">${body}</g>`).join("");
  return svg(
    800,
    `<g transform="translate(350 400)" stroke-width="2">
      <circle r="26"/>${ring(8, '<circle cy="-13" r="5"/>')}
      ${ring(12, '<path d="M0 -26 C-18 -48 -14 -74 0 -88 C14 -74 18 -48 0 -26Z"/><path d="M0 -40 V-70"/>')}
      <circle r="92"/><circle r="104"/>${ring(24, '<circle cy="-98" r="4"/>')}
      ${ring(12, '<path d="M-27 -101 C-40 -140 -18 -168 0 -186 C18 -168 40 -140 27 -101"/><path d="M-12 -108 C-20 -134 -8 -150 0 -160 C8 -150 20 -134 12 -108Z"/><circle cy="-126" r="6"/>')}
      <circle r="194"/>
      ${ring(24, '<path d="M-25 -192 Q0 -232 25 -192"/><circle cy="-203" r="5"/>')}
      ${ring(24, '<path d="M0 -213 C-16 -232 -12 -252 0 -266 C12 -252 16 -232 0 -213Z" transform="rotate(7.5)"/>')}
      <circle r="274"/><circle r="286"/>
      ${ring(12, '<path d="M-74 -276 Q-40 -342 0 -342 Q40 -342 74 -276"/><path d="M-46 -283 Q-22 -322 0 -322 Q22 -322 46 -283"/><path d="M0 -290 C-12 -298 -12 -308 0 -314 C12 -308 12 -298 0 -290Z"/>')}
    </g>${[[50, 60], [650, 60], [50, 740], [650, 740]].map(([x, y]) => `${leaf(x, y, 34)}${star(x < 350 ? x + 62 : x - 62, y, 13)}`).join("")}`
  );
}

const SHEETS = [
  { file: "alphabet-tracing-a-to-e", title: "Trace and Colour: A to E", hint: "Trace each dotted letter, say its sound, then colour the picture.", body: tracing() },
  { file: "counting-and-colouring-1-to-5", title: "Count and Colour: 1 to 5", hint: "Colour the number, then count the pictures out loud as you colour them.", body: counting() },
  { file: "my-sunday-school-story-page", title: "My Sunday School Story Page", hint: "Works with any Bible story: listen, draw, write and pray.", body: sundaySchool() },
  { file: "mindful-mandala-colouring-page", title: "A Quiet Moment", hint: "Start at the centre and work outwards, one ring at a time.", body: mindful() },
];

const page = (sheet) => `<!doctype html><html lang="en-ZA"><head><meta charset="utf-8"><title>${sheet.title} | Seasonedz Group</title>
<link href="https://fonts.googleapis.com/css2?family=Andika&family=Baloo+2:wght@700&family=Nunito+Sans:wght@400;700&display=block" rel="stylesheet">
<style>*{box-sizing:border-box;margin:0}body{width:794px;height:1122px;padding:38px 47px;display:flex;flex-direction:column;align-items:center;justify-content:space-between;background:#fff;color:#222;font-family:"Nunito Sans"}
header,footer{width:100%;text-align:center}h1{font:700 34px "Baloo 2";line-height:1.2}p{font-size:16px}footer p{font-size:12px;line-height:1.5;color:#444}</style></head>
<body><header><h1>${sheet.title}</h1><p>${sheet.hint}</p></header>${sheet.body}
<footer><p>Free to print for home, classroom and Sunday school use. Please do not resell.<br><strong>Seasonedz Group</strong>, educational, Bible and mindfulness colouring books: www.seasonedzgroup.co.za</p></footer></body></html>`;

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
for (const sheet of SHEETS) {
  const tab = await browser.newPage({ viewport: { width: 794, height: 1122 } });
  await tab.setContent(page(sheet), { waitUntil: "networkidle" });
  await tab.evaluate(() => document.fonts.ready);
  await tab.pdf({ path: `${OUT}${sheet.file}.pdf`, width: "210mm", height: "297mm", printBackground: true, pageRanges: "1" });
  const shot = (await tab.screenshot()).toString("base64");
  const webp = await tab.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: 480, height: 678 });
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, 480, 678);
    return canvas.toDataURL("image/webp", 0.85).split(",")[1];
  }, shot);
  writeFileSync(`${OUT}${sheet.file}.webp`, Buffer.from(webp, "base64"));
  await tab.close();
}
await browser.close();
