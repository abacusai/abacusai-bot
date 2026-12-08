import { describe, expect, it } from "vitest";

import { fixedTokens, historyTokens } from "./extensions/spend-governor.js";
import { messageTokens, textTokens } from "./text-tokens.js";

const repeat = (unit: string, chars: number): string =>
  unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars);

// Sample prose per script; each is repeated to 12,000 characters.
const SAMPLES: Record<string, { text: string; atLeast: number }> = {
  english: {
    text: "Please read my notes and reply only with ok. ",
    atLeast: 0.25,
  },
  turkish: {
    text: "Sipariş defterini oku, düğün pastası kaç kişilik? ",
    atLeast: 0.25,
  },
  spanish: {
    text: "¿Cuál era el código del pedido de la tarta? ",
    atLeast: 0.25,
  },
  russian: {
    text: "Пожалуйста, прочитай мои заметки и ответь. ",
    atLeast: 0.45,
  },
  arabic: { text: "يرجى قراءة ملاحظاتي والرد فقط بكلمة حسنا. ", atLeast: 0.5 },
  hindi: { text: "कृपया मेरे नोट्स पढ़ें और केवल ठीक है लिखें। ", atLeast: 0.6 },
  bengali: { text: "দয়া করে আমার নোট পড়ুন এবং শুধু ঠিক আছে লিখুন। ", atLeast: 0.6 },
  thai: { text: "โปรดอ่านบันทึกของฉันและตอบว่าตกลง ", atLeast: 0.7 },
  chinese: { text: "请阅读我的笔记，只回复好的。", atLeast: 0.95 },
  japanese: {
    text: "私のメモを読んで、了解とだけ返信してください。",
    atLeast: 0.95,
  },
  korean: { text: "제 메모를 읽고 알겠다고만 답해 주세요. ", atLeast: 0.7 },
};

describe("textTokens: a text's size by its script, never under four characters a token", () => {
  it("ASCII stays exactly four characters a token", () => {
    for (const n of [0, 1, 3, 4, 5, 4001])
      expect(textTokens("a".repeat(n))).toBe(Math.ceil(n / 4));
  });

  for (const [name, { text, atLeast }] of Object.entries(SAMPLES))
    it(`${name}: at least ${atLeast} a character, at most 1`, () => {
      const sample = repeat(text, 12_000);
      const length = [...sample].length;
      const tokens = textTokens(sample);
      expect(tokens).toBeGreaterThanOrEqual(Math.ceil(sample.length / 4));
      expect(tokens / length).toBeGreaterThanOrEqual(atLeast);
      expect(tokens / length).toBeLessThanOrEqual(1);
    });

  it("a Hindi paste is judged at its measured size, not a third of it", () => {
    // DeepSeek V4.1 Flash billed ~35,300 tokens for 60,000 characters of Hindi
    // notes (40,737 Devanagari, 19,278 ASCII digits, spaces and punctuation).
    const notes = repeat("नोट 21: बाज़ार और संतरा दिन 21 को मिले। ", 60_000);
    const tokens = textTokens(notes);
    expect(tokens).toBeGreaterThan(30_000);
    expect(tokens).toBeLessThan(45_000);
    expect(Math.ceil(notes.length / 4)).toBe(15_000);
  });

  it("emoji cost a few tokens each, joined sequences more", () => {
    expect(textTokens("🎂")).toBe(2);
    expect(textTokens("🎂🎉👍")).toBe(6);
    // Family: four people joined by three zero-width joiners.
    expect(textTokens("👨‍👩‍👧‍👦")).toBeGreaterThanOrEqual(8);
  });

  it("the whole check counts by script: a Hindi system prompt, a Hindi message in the history, a tool result", () => {
    const hindi = repeat("कृपया मेरे नोट्स पढ़ें और केवल ठीक है लिखें। ", 8_000);
    const session = (systemPrompt: string) => ({
      systemPrompt,
      agent: { state: { tools: [] } },
    });
    expect(fixedTokens(session(hindi))).toBe(textTokens(hindi));
    expect(fixedTokens(session(hindi))).toBeGreaterThan(2 * (hindi.length / 4));
    const user = {
      role: "user",
      content: [{ type: "text", text: hindi }],
      timestamp: 0,
    };
    const tool = {
      role: "toolResult",
      toolCallId: "t",
      toolName: "read",
      content: [{ type: "text", text: hindi }],
      isError: false,
      timestamp: 0,
    };
    expect(messageTokens(user as never)).toBe(textTokens(hindi));
    expect(historyTokens([user, tool])).toBe(2 * textTokens(hindi));
    // English is counted exactly as before.
    const english = {
      role: "user",
      content: "Reply only with ok. ".repeat(400),
      timestamp: 0,
    };
    expect(messageTokens(english as never)).toBe(
      Math.ceil(english.content.length / 4)
    );
  });
});

// DeepSeek V4.1 Flash's own count (prompt_tokens, 7 Dec) per character of
// each sentence, repeated: the estimate must never be under it, and not so
// far over that a chat is summarised long before it is full.
const MEASURED: ReadonlyArray<readonly [string, string, number]> = [
  [
    "hindi",
    "मेरी बेकरी सुबह सात बजे खुलती है और हम हर दिन ताज़ा ब्रेड, केक और बिस्कुट बनाते हैं। ग्राहक अक्सर हमारी इलायची वाली चाय और गरम समोसे पसंद करते हैं। ",
    0.486,
  ],
  [
    "marathi",
    "आमची बेकरी सकाळी सात वाजता उघडते आणि आम्ही दररोज ताजे पाव, केक आणि बिस्किटे बनवतो। ग्राहकांना आमचा वेलची चहा खूप आवडतो। ",
    0.594,
  ],
  [
    "bengali",
    "আমাদের বেকারি সকাল সাতটায় খোলে এবং আমরা প্রতিদিন তাজা রুটি, কেক আর বিস্কুট বানাই। ক্রেতারা আমাদের এলাচ চা খুব পছন্দ করেন। ",
    0.375,
  ],
  [
    "tamil",
    "எங்கள் பேக்கரி காலை ஏழு மணிக்கு திறக்கிறது, நாங்கள் தினமும் புதிய ரொட்டி, கேக் மற்றும் பிஸ்கட் செய்கிறோம். ",
    0.561,
  ],
  [
    "thai",
    "ร้านเบเกอรี่ของเราเปิดตอนเจ็ดโมงเช้า และเราอบขนมปัง เค้ก และคุกกี้สดใหม่ทุกวัน ลูกค้ามักชอบชาเย็นของเรา ",
    0.423,
  ],
  [
    "arabic",
    "يفتح مخبزنا في السابعة صباحاً ونخبز كل يوم خبزاً طازجاً وكعكاً وبسكويتاً. يحب الزبائن الشاي بالهيل والمعجنات الساخنة. ",
    0.425,
  ],
  [
    "hebrew",
    "המאפייה שלנו נפתחת בשבע בבוקר ואנחנו אופים כל יום לחם טרי, עוגות ועוגיות. הלקוחות אוהבים את התה עם ההל. ",
    0.452,
  ],
  [
    "russian",
    "Наша пекарня открывается в семь утра, и каждый день мы печём свежий хлеб, торты и печенье. Покупатели любят наш чай с кардамоном. ",
    0.338,
  ],
  [
    "greek",
    "Ο φούρνος μας ανοίγει στις επτά το πρωί και κάθε μέρα ψήνουμε φρέσκο ψωμί, κέικ και μπισκότα. Οι πελάτες λατρεύουν το τσάι μας. ",
    0.444,
  ],
  [
    "chinese",
    "我们的面包店每天早上七点开门，每天都烤新鲜的面包、蛋糕和饼干。顾客们很喜欢我们的豆蔻奶茶和热乎乎的点心。",
    0.596,
  ],
  [
    "japanese",
    "私たちのパン屋は毎朝七時に開店し、毎日焼きたてのパン、ケーキ、クッキーを作っています。お客様はカルダモンティーが大好きです。",
    0.79,
  ],
  [
    "korean",
    "우리 빵집은 매일 아침 일곱 시에 문을 열고 신선한 빵과 케이크, 쿠키를 굽습니다. 손님들은 우리 카다멈 차를 아주 좋아합니다. ",
    0.75,
  ],
  [
    "vietnamese",
    "Tiệm bánh của chúng tôi mở cửa lúc bảy giờ sáng và mỗi ngày chúng tôi nướng bánh mì, bánh ngọt và bánh quy tươi. ",
    0.504,
  ],
  [
    "turkish",
    "Fırınımız sabah yedide açılıyor ve her gün taze ekmek, pasta ve kurabiye pişiriyoruz. Müşteriler kakuleli çayımızı çok seviyor. ",
    0.438,
  ],
  [
    "english",
    "Our bakery opens at seven in the morning and every day we bake fresh bread, cakes and biscuits. Customers love our cardamom tea. ",
    0.217,
  ],
];

describe("textTokens against the provider's own counts", () => {
  for (const [name, sentence, real] of MEASURED)
    it(`${name}: between its real size and under twice it`, () => {
      const text = sentence.repeat(16);
      const ratio = textTokens(text) / text.length / real;
      expect(ratio).toBeGreaterThanOrEqual(1);
      expect(ratio).toBeLessThan(1.9);
    });

  it("a 30,000-character Hindi paste of notes: about its real 17,610 tokens", () => {
    const W =
      "नदी बाज़ार खाता संतरा खिड़की शांत संकेत बंदरगाह लालटेन तांबा घास टिकट बैंगनी इंजन बगीचा जेब शिखर ग्रह संगमरमर कैनवास".split(
        " "
      );
    let notes = "";
    for (let i = 539; notes.length < 30_000; i++)
      notes += `नोट ${i}: ${W[i % 20]} और ${W[(i * 3) % 20]} दिन ${i % 31} को ${W[(i * 7) % 20]} के पास ${W[(i * 11) % 20]} से मिले। `;
    expect(notes.length).toBe(30_023);
    const ratio = textTokens(notes) / 17_610;
    expect(ratio).toBeGreaterThanOrEqual(0.98);
    expect(ratio).toBeLessThan(1.2);
  });
});
