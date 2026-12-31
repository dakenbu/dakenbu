// 教材部分は CC BY-SA 4.0。Wikisource 投稿者・固定版・変更内容は data/classics/OGURA.md。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { matchesClassicReading } from "../src/shared/classic-typing.ts";
import { ogura, kimariji } from "../src/shared/ogura.ts";
import { JapaneseTypingEngine } from "../src/shared/typing-engine.ts";
import { assembleOgura, checkOguraRevisions } from "./check-ogura-revisions.mjs";

const read = name => readFileSync(new URL(`../data/classics/${name}`, import.meta.url), "utf8");
const digest = value => createHash("sha256").update(value).digest("hex");
const report = read("OGURA.md");
const rows = report.split("\n").filter(line => /^\| \d+ \|/.test(line));

// 照合済みの教材版1。番号順に一首の全項目と照合表の対応行を別々に固定（SHA-256 の先頭128ビット）。
const fixed = `
eedc86b40c216da9e78ace94c9bdff06 77d4e53055b5bcf5163ea3736f67f082
1ee5526e2d7ce132394d8cec527c06f6 a2ff2da85b8de97d6f26b146e70065e1
276d5ccd8882244aa016d277608cc216 f2d19eb5a8f3b8c66948a73e7aea2e74
4ada7cb68e1246d8657dbd6708b0c3f5 43d0e6c98fa046434f520147804f8d9a
cbd89a095ad1bd79f404e2f02170d718 a865235d6ea95a7b046b51a74edcede5
7b4d64aa6876707a44bb2e9a26d9ad1a cefe348796da169e41a7248c63c9e454
9d8b28aaa0ee4e9caae6d94ab155665b 74f272e75cf0dd62a072a1fa9f9ef523
d83e2ffa78f4c94d79f0205e2f9d617b e0d725ad68e4df414ed780003101632a
04519b64fae2d038cab5ec3b0de49376 2909eb74b8d85febd35e4bf8add14332
6254c0df75a57643136c327d2fcd2716 040066fd343148e894d3545a72e5a53a
8719e6ac2cfa461eb505b226bf010b67 11c579c4b5055e969a76fad119e99b6c
cba136ba62d0632bd9c1c210bc60e5c1 6f525151fe958f3ecd626450dbe237e0
93dd846966c67ee254362c50edb76788 cfae4e28654a26e585e3c168549778af
92b4eb7a95a805ca5f7ee068dbb83a83 11fd64b73ed99b8ae00edb6dedb51735
f88a19ebbd79acc30d5ad0feb7a374c1 bfedf8eadd5cde7eeb760b4c4a4f9cb0
ca650338442b7c5a44f725b2acbb6352 ae0eba865cedd46f8221d8cc81e480b8
8fb74375d4b39b9ae30db6b319a81994 303f6a6af65b1442a90ee07e3bbab2ce
6ab3aadab8ad8bfc99f4c35862ec5af5 236106d15416177ae4e001eaf45c0a0d
369595b065a16741ac60c39c11b6db33 3b0eee7c44cc432dba8382d2a28fcce8
fa3a20a8c460cd560b0cfd469b219e02 c79021c2fdd37fa0c8b60873034752f9
1370498bc4095cb4478f738195cee7b1 a9725b911ddb79f9effbeefc6cbe9c0c
7f682bf20fce6f6a4139c981fb0b8e3f 0527c0c539004ab33f912aa5dd801570
221a15dcb7855e623cdea3c91ba2b900 e8768a6b706e2d2c09dda1a652cb48ec
2d155deebaf5e901e4b8af457ae710ce 3a58265597f49ef7e45ee92b15cf8bfb
74895a37672f41328da1a1b067f2c2a0 0828c36816c4cce03fb1403082339db9
c86fe3d0a91dc99fda0423a87e7cdd72 473c37b9bfa5523a3b1cef75d84ee9f3
86edf46521e315369da1d7d80ed29877 da435ce717d8afc37a156a7a990e31c7
0f36ee4bd9f1a2fe9a23e7887bfb55a5 e40beb5b36d9ab74e1d4214220efae5a
2825e5f13cf92a4ecffef362d38d5ec1 3ad10f76046054c0f7bc2f4b94ae993f
c2ce807b6081e4c5a24028fdd54c6d1b 07d73a7cd5e16447448e466a5e9490db
12eb5c1c18a6262fcd45280f3aa3270a dcbe38cffbe154981f4d4b8ecc323996
45928c567a88595a4a7c48b2ba2b0ded ea5db3efbf5c7a35c4f6bb30253c3fcd
baf24d38c239537a4b54808caf0654d3 2f2426e556a5cbd82dced52649b59a09
07a80f266acf2ccbcc87be408b87f386 3e6edceb7faf93b2a9847dc51a7a6ac3
af2817f74415e64a5f062c66defaf1de 74cac51ddbfe00296e0affe6a03bceae
72fcd23c8fe2958d48fa59cdb2b1b059 403451d24b403a0b1c39a29e0f8ce31d
a866597cbe928f29e0a2792743e1c272 330151bd023a504c13f83b830f8a71ca
993f3446108245f99b32f3db2116dbd1 7495b45b147fe5c1f9cbf7eb8a9b13ee
b8b083b7afe69156ad2c96cb25faccd8 283745dff1cb53070a07dd6651aca649
1ad1dd7bb361d29bcbb3ef4640565ef6 9fb00fc45542b8672aff9376cd10e1dd
17a85340b239aa88b59ec3078c200563 26a6e89df5b0b442f29f9e160eb520de
a9640dfe7fcc76bad94f33731d458843 437dd964e85f68ac074796b746964fe1
58e91823991a3fe0078b48e844e4d812 b742fd4cf15e3dfbc8b8238d45394794
5615adc4fc59e01586eb6be62a25d492 5b8b018a238bf3164e2301b50d1e913e
2b574801e1009bc20011fb9c2e1f351d c8787cd1fa4303f95bd7db41ed3d7bfe
007191c303d4c047c08cf379dcbed948 bd80faafe196cfde5ebf629d36a7fe05
3333d309f1f41439a667d1e836c44202 47156c327ce53776b4ee6d0e715bb800
3166065ea846064dea41fd10b049bd88 bf761ab2e7b2aaff699a85c2369413c7
e7833d7ee94d2b856a0962267e994d18 1caa05a5bcca82cb879dd7335d32babd
b15677d08b7ef1217df0540df048a06a 3bf27befd6e253e36ccf988865ee51cd
5b3cab5a2c75f90514b9372430d087a1 3958204bc619b418b4662d9a3eec0aa3
247c781a0e3c2d2bf5cb51ca315e42e0 0fd6ec7a0f54676e91bb48ba99952c2a
d9fd92f833c2d97f305b977d9bc0c6ef 4bab9a6b03555a940cd5985d5f4ddd10
0a9a6d7f2cc57b2c66fef382c3079982 e61845090d7470e25639ebd322dc9257
c8f0b09ad76ac20780250c067406c942 260156f2947d7ba3f475fb63634ca20b
7e294c3166fac89f5c9f2b542df6ad48 3866dcb1063e66359b01a613babcf68d
33ededf1242c6a4f3aa96fceaca1bb93 b029dd735d4996ffc0c80decdcd16299
b27daaf38e600a6433498a330562dc7c 58d6cc17d8ea7321751d55bd40f408c4
a1172eb7e1317f7293e3856794a6ab1d efbd44f54a035c66787e5dfae2e9dc32
5a61b08ac3bc357b456419d8bc94d2f4 be57576a1cc644d9b7a3b98b49891938
cf80940faa28b156ea045d6112530540 b3df6ab02e3697a7aeca5f7b31f13e58
efbc7cf4528a9bb689d01eba9d12fd0a e01d781f084f48a60d10a55485291801
ff8f86346ccb5fbc50f8ddfbc02289d5 f2af441e70435e4af0490829b94eff97
86c0a51049579f0ac36cca4d580ee2fa 3948e127305193018e9f10688c9f0f76
45203ea9d8363bc2c10f8b8d2b9c3bb3 6887690674fabc82dc384c9f24a4e8e0
ff4e8b86dfc839ab5ecabb5c6b77ec2d 60e1c12c2c67b70eb2692224f05f8d3f
091180b5c2e839b6f28f879fa1326bee dc5aeb82631ed47691db72ccdc3b6b37
0ddb705235926087d8b50868085a4135 21ececb0a56bb8739e58e792eb56af27
8e51075b3107de20883e53a080899191 b40e5d33f57f401aba068bda58a62f76
6f908de40d4720c3e8ef24ab00315d59 10ab9a87020050f4cdf64c46ef7cbf4d
e796f5883c561ce49162eed625f17a70 51b09a5d8cd9bd401b9c71bd2ff6e54a
5b087d092ed9c4bbbbffaac81f6e97d9 9178ce83303100dd7225262b103a6107
cc88093c248f1d88a1c1701f2604725b a54018348c6abcaa560a3a42c056f176
e1fbc59f01c43f23f37f4728842ff425 8bcb76f799418974544020dd91b9ad45
80d7405415340e82d4ffcc971d40c6f4 1abd3a0519e5e3554f0c30d88faecebc
7cb9eace06be8fc637f4ae9bdd885265 36ad52d4e8df9ea4b5ff3741bc334451
ef9ca1c05fcbc3b3f7059e70d5709769 dceb811459a25e05eaec30a65c5246b8
baa0393c94b6c3fc79acb5cf38d59a24 4864aed733f0bde29c31f39213d576c6
ac7b8dbd250290f4b3e1925bcf9a1e8a 996bd51da2f4ce7719735d93a99dde7e
90765a5d060b525b3e269f0179047873 e55ca6647197ea4337c42739a2d73b8f
22420ceaf69fa377761346641111d2f3 3dddc418a040d7cf4d853462ab1d8342
3d18b58db7bb301e8a09f8d2bad573d9 f954ceaa294f360b021dc30dd0a279fd
82abb9f4d56c2a5b9c0c9928a205ab08 5077aab2ebbe7ed1885cc4875e628db8
a88b6e7f05a741990de04889a6a84e89 f035aef91bb514a134df7b29c1f9181e
3fdbb5805e26ce6b63337c241248a999 f5f90b37b63e241431093846283c6248
69d04b325819f0fda2d5d4b6d32c9b49 962714737227a759727bd8b8fcb4fd79
c5272d1d3459b2d51114c6b2743a7309 35bf9e8f7b57ee4f6a451b94636bea2b
7615a0188717e919e603b444f27804dd 100c785dd76b228d09286d50047ae93c
9adbd517600fe6f158ad6db25cf82433 891793f7e62d153a7a51bf695983498a
19100616350b28c1e6a8fb4aaa7ef057 3bd4b80abe9febae752ea7d0274ba553
6ae99724303aba85971cedca5ee04207 4bef93ee550b8997675be88baeff7882
6f8dcea913067891eba8fd19b21deac0 8a815390e334fa0c9e9c27c8b443d489
7d3c82313315a29faa08e1bc322d3f34 3e8634a429825f090411fede1f0a3359
5b1cb51e229d956e726afe3b2d31a216 2091a10152d2b28a41e24af13429b6b4
9cbd3938468f7b7e17358f68047105da 32793d011e5ae00e423d04c204844df5
fe7ea2427a1ffaee41c7493227868d22 fd921c18c414bdd5662e7eca964a2d70
494a41e1f04a5724c28300e4436a7f0d de2df0bbd9de1675dca3e9f1b57f1f83
cfda7c80c790d5535a69b7270d6711c6 e2eb8f2d96ea46f9d4b1334afe95aa56
393cda7c8f5ae602cd8ead1cce57e033 79d84358c1ee493c30ffd154dbba6878
52effd10b43cb8177add1f9971426759 7d983c997723c8d619586b252eae28de
`.trim().split("\n").map(line => line.split(" "));

function checkPoems(poems) {
  expect(poems).toHaveLength(100);
  poems.forEach((poem, i) => {
    const number = i + 1;
    expect(poem).toMatchObject({ number, id: `ogura-${String(number).padStart(3, "0")}`, revision: 1 });
    expect(poem.segments).toHaveLength(5);
    expect(poem.authorReading).toMatch(/^[ぁ-ん]+$/u);
    for (const { text, reading } of poem.segments) {
      expect(text).toMatch(/^\S+$/u);
      expect(reading).toMatch(/^[ぁ-ん]+$/u);
    }
    expect(digest(JSON.stringify(poem)).slice(0, 32), poem.id).toBe(fixed[i][0]);
  });
}

const materials = { pilot: JSON.parse(read("pilot.json")), additions: JSON.parse(read("ogura.json")) };

test("pilot.json の第1〜3番と ogura.json の第4〜100番は照合済みの全100首と一致する", () => {
  expect(digest(read("pilot.json"))).toBe("e77d77364556014f7afb3d3d7eec8ce9f2f6272c3c11d03f740597f7714a8027");
  expect(materials.pilot).toEqual(ogura.slice(0, 3));
  expect(materials.additions).toEqual(ogura.slice(3));
  checkPoems(ogura);
});

const join = (parts, key = "reading") => parts.map(part => part[key]).join("");

function moveBoundary(parts) {
  for (const key of ["text", "reading"]) {
    const before = join(parts, key);
    parts[3][key] = parts[2][key].slice(-1) + parts[3][key];
    parts[2][key] = parts[2][key].slice(0, -1);
    expect(join(parts, key)).toBe(before);
  }
}

test("版の照合対象は練習の全100首と一致し、無変更やオブジェクトのキー順だけの違いは通る", () => {
  const current = structuredClone(materials);
  expect(assembleOgura(current)).toEqual(ogura);
  checkOguraRevisions(materials, current);
  const reverseKeys = obj => Object.fromEntries(Object.entries(obj).reverse());
  current.additions[0] = reverseKeys(current.additions[0]);
  const parts = current.additions[0].segments;
  parts[0] = reverseKeys(parts[0]);
  checkOguraRevisions(materials, current);
});

test("第3番の版を進めても第4番が初版に戻れば不合格。第4番の改訂を引き継げば通る", () => {
  const previous = structuredClone(materials);
  const prior = assembleOgura(previous);
  prior[2].revision = 1;
  prior[3].revision = 2;
  const current = structuredClone(previous);
  const next = assembleOgura(current);
  next[3].revision = 1;
  for (const revision of [2, 3]) {
    next[2].revision = revision;
    expect(() => checkOguraRevisions(previous, current)).toThrow(/第4番.*後退/);
  }
  next[2].revision = 2;
  next[3].revision = 2;
  checkOguraRevisions(previous, current);
});

test.each([
  [3, "作者", poem => { poem.author += "朝臣"; }],
  [4, "句境界", poem => moveBoundary(poem.segments)],
  [100, "末句の読み", poem => { poem.segments[4].reading += "あ"; }],
  [100, "項目の追加", poem => { poem.note = "追記"; }],
])("第%d番の%sを変えたら、その歌の版を上げるまで通らない", (number, _, change) => {
  const current = structuredClone(materials);
  const poem = assembleOgura(current)[number - 1];
  change(poem);
  expect(() => checkOguraRevisions(materials, current)).toThrow(`第${number}番の内容`);
  poem.revision++;
  checkOguraRevisions(materials, current);
});

test.each([
  ["pilot.json への別教材の混入", data => data.pilot.unshift({ id: "extra", revision: 1, segments: [] })],
  ["ogura.json への別教材の混入", data => data.additions.push({ id: "extra", revision: 1, segments: [] })],
  ["第1番の歌番号違い", data => { data.pilot[0].number = 2; }],
  ["第2番の固定ID違い", data => { data.pilot[1].id = "ogura-003"; }],
  ["第3番の欠落", data => data.pilot.pop()],
  ["第4番の重複", data => { data.additions[1] = data.additions[0]; }],
  ["第4番の収録先違い", data => data.pilot.push(data.additions.shift())],
  ["第100番の固定ID違い", data => { data.additions.at(-1).id = "ogura-099"; }],
])("公開版と改訂版の両方で%sを拒否する", (_, change) => {
  const invalid = structuredClone(materials);
  change(invalid);
  expect(() => checkOguraRevisions(invalid, materials)).toThrow();
  expect(() => checkOguraRevisions(materials, invalid)).toThrow();
});

test.each([undefined, "1", 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])("公開版と改訂版の不正な教材版 %s を拒否する", revision => {
  const invalid = structuredClone(materials);
  invalid.additions.at(-1).revision = revision;
  expect(() => checkOguraRevisions(invalid, materials)).toThrow(/第100番.*教材版が不正/);
  expect(() => checkOguraRevisions(materials, invalid)).toThrow(/第100番.*教材版が不正/);
});

test("欠番・重複・作者違い・本文の入替・区切りだけの移動を検出", () => {
  expect(() => checkPoems(ogura.slice(1))).toThrow();
  const changed = structuredClone(ogura);
  changed[3] = changed[4];
  expect(() => checkPoems(changed)).toThrow();
  changed[3] = { ...ogura[3], author: ogura[4].author };
  expect(() => checkPoems(changed)).toThrow();
  changed[3] = { ...ogura[3], segments: ogura[4].segments };
  changed[4] = { ...ogura[4], segments: ogura[3].segments };
  expect(() => checkPoems(changed)).toThrow();
  const moved = structuredClone(ogura);
  moveBoundary(moved[3].segments);
  expect(() => checkPoems(moved)).toThrow();
});

// 照合で見つかった境界差を採用記録とは独立に列挙。今回の実資料は全四境界で一致。
const boundaryDifferences = [];

function checkBoundaries(number, field, differences) {
  const required = differences.filter(diff => diff.number === number);
  const records = field === "差なし" ? [] : JSON.parse(field);
  expect(records).toHaveLength(required.length);
  required.forEach((diff, i) => {
    const record = records[i];
    expect(record).toMatchObject(diff);
    for (const key of ["句", "底本", "照合先", "採用", "理由", "根拠URL"]) {
      expect(record[key]).toMatch(/\S/u);
    }
    expect(record.根拠URL).toMatch(/^https:\/\/.+/);
  });
}

function checkRecords(lines, differences) {
  expect(lines).toHaveLength(100);
  lines.forEach((line, i) => {
    const fields = line.split("|").slice(1, -1).map(field => field.trim());
    expect(fields).toHaveLength(7);
    expect(fields[0]).toBe(String(i + 1));
    checkBoundaries(i + 1, fields[4], differences);
    expect(digest(line).slice(0, 32), `第${i + 1}番の照合記録`).toBe(fixed[i][1]);
  });
}

test("全100首の照合記録が揃い、作者・本文・読みの判断と根拠が残る", () => {
  checkRecords(rows, boundaryDifferences);
  expect(() => checkRecords(rows.slice(1), [])).toThrow();
  for (const [number, column] of [[28, 2], [70, 4], [74, 6], [5, 7]]) {
    const changed = [...rows];
    const fields = changed[number - 1].split("|");
    fields[column] = " ";
    changed[number - 1] = fields.join("|");
    expect(() => checkRecords(changed, [])).toThrow();
  }
});

test.each([[63, "みちまさ"], [79, "あきすけ"]])("第%d番の判断欄から左京大夫の採用読みを再現できる", (number, name) => {
  const decision = rows[number - 1].split("|")[6];
  const position = "「左京」と「大夫」の間";
  const title = "さきやうだいぶ".replace("やう", "ょう");
  function checkReading(reason, reading) {
    expect(reason).toContain(position + "の「の」");
    expect(reading).toBe(title.replace("だいぶ", "のだいぶ") + name);
  }

  const { authorReading } = ogura[number - 1];
  checkReading(decision, authorReading);
  expect(() => checkReading(decision.replace(position, "官職後"), authorReading)).toThrow();
  expect(() => checkReading(decision, title + "の" + name)).toThrow();
});

test("連結が同じで第三・四句の境界だけ異なる場合も記録がなければ保留", () => {
  const parts = structuredClone(ogura[3].segments);
  moveBoundary(parts);
  const boundary = s => s[2].text + "／" + s[3].text.slice(0, 3);
  const diff = {
    number: 4, 句: "第三・四句", 底本: boundary(ogura[3].segments),
    照合先: boundary(parts),
  };
  expect(() => checkRecords(rows, [diff])).toThrow();
  const complete = {
    ...diff, 採用: diff.底本, 理由: "底本の改行を維持",
    根拠URL: "https://ja.wikisource.org/w/index.php?oldid=240235",
  };
  checkBoundaries(4, JSON.stringify([complete]), [diff]);
  for (const key of Object.keys(complete)) {
    const missing = { ...complete };
    delete missing[key];
    expect(() => checkBoundaries(4, JSON.stringify([missing]), [diff])).toThrow();
  }
});

test("出典・翻案・配布条件を追跡できる", () => {
  for (const term of [
    "日本語版 Wikisource 投稿者", "title=小倉百人一首&action=history",
    "https://ja.wikisource.org/w/index.php?oldid=240235", "第4〜100番", "2026-12-30",
    "変更内容", "五句に分割", "入力用の読み", "公開サイト", "公開リポジトリ", "無保証",
    "https://creativecommons.org/licenses/by-sa/3.0/legalcode.en",
    "https://creativecommons.org/licenses/by-sa/4.0/deed.ja",
    "https://polygondrill.com/firstkaruta/list", "照合専用", "保留は0件", "競技用ではない",
  ]) expect(report).toContain(term);
});

function checkKeys(reading) {
  const engine = new JapaneseTypingEngine(reading);
  const keys = engine.getDisplayState().remainingRomaji;
  expect(keys.length).toBeGreaterThan(0);
  for (let i = 0; i < keys.length; i++) {
    expect(engine.isCompleted()).toBe(false);
    const last = i === keys.length - 1;
    const result = engine.inputKey(keys[i]);
    expect(result.accepted).toBe(true);
    expect(result.wordCompleted).toBe(last);
    expect(engine.isCompleted()).toBe(last);
  }
  // 完了後は wordCompleted が true のままでも、余分な一打は受理されない。
  expect(engine.inputKey("a").accepted).toBe(false);
  expect(matchesClassicReading(reading, keys)).toBe(true);
  expect(matchesClassicReading(reading, keys.slice(0, -1))).toBe(false);
  expect(matchesClassicReading(reading, keys + "a")).toBe(false);
}

// 最初の3首の独立した手入力例は scripts/classics.test.mjs に維持。
for (const { number, segments, authorReading } of ogura) {
  test(`第${number}番の全文・下の句・作者は最終打で初めて完了する`, () => {
    checkKeys(join(segments));
    checkKeys(join(segments.slice(3)));
    checkKeys(authorReading);
  });
}

test("決まり字は全100首で一意かつ最短", () => {
  const upper = ogura.map(poem => join(poem.segments.slice(0, 3)));
  for (const { number } of ogura) {
    const prefix = kimariji(number);
    expect(upper[number - 1].startsWith(prefix)).toBe(true);
    expect(upper.filter(s => s.startsWith(prefix))).toHaveLength(1);
    expect(upper.filter(s => s.startsWith(prefix.slice(0, -1))).length).toBeGreaterThan(1);
  }
  expect(kimariji(31)).toBe("あさぼらけあ");
  expect(kimariji(64)).toBe("あさぼらけう");
});
