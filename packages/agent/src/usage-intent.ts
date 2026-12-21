import { normalizedText, wordsPattern } from "./complaint.js";
import { proseOf } from "./usage-words.js";

// Separate from the success pitch veto. A refusal, edit or bare error word
// says too little about the previous result to count as a failure.
const FAILURE = wordsPattern([
  "still doesn't work",
  "still doesnt work",
  "still does not work",
  "still not working",
  "still isn't working",
  "still doesn't open",
  "still broken",
  "same error",
  "same problem again",
  "failed again",
  "keeps crashing",
  "still fails",
  "mesmo erro",
  "ainda não funciona",
  "continua sem funcionar",
  "falhou de novo",
  "çalışmıyor",
  "aynı hata",
  "yine olmadı",
  "hala açılmıyor",
  "mismo error",
  "sigue sin funcionar",
  "todavía no funciona",
  "otra vez falla",
  "gleicher fehler",
  "derselbe fehler",
  "funktioniert immer noch nicht",
  "même erreur",
  "ne marche toujours pas",
  "ne fonctionne toujours pas",
  "stesso errore",
  "ancora non funziona",
  "non funziona ancora",
  "masih tidak berfungsi",
  "masih tidak bisa",
  "kesalahan yang sama",
  "error yang sama",
  "dezelfde fout",
  "werkt nog steeds niet",
  "ten sam błąd",
  "nadal nie działa",
  "abhi bhi nahi chal raha",
  "phir se error",
  "अभी भी काम नहीं कर रहा",
  "फिर वही गलती",
]);
// No word separators required in these scripts.
const FAILURE_CJK =
  /同じエラー|まだ動かない|まだ動きません|まだ直っていません|같은 오류|여전히 작동하지|아직도 안 돼|同样的错误|同樣的錯誤|还是不行|還是不行|仍然无法|仍然無法/u;

export const reportsFailure = (text: string): boolean => {
  const prose = normalizedText(proseOf(text)).replace(/\s+/gu, " ");
  return FAILURE.test(prose) || FAILURE_CJK.test(prose);
};

// The first own message is available even when the initial request cannot
// run a tool or reach a judge. A greeting or ambiguous ask stays "other".
const INTENTS = [
  [
    "automation",
    "automate*|automation|routine|schedule a|every day|every morning|cron|automatizar|rotina|her gün|automatisieren|chaque jour|setiap hari",
    /每天|毎日|매일/,
  ],
  [
    "site",
    "website*|web site|webpage*|landing page|site|sitio web|página web|web sitesi|homepage|shopify|webseite|sito web",
    /网站|網頁|網站|ウェブサイト|웹사이트/,
  ],
  [
    "document",
    "deck|slides|presentation|powerpoint|ppt*|pdf|document*|apresentação|sunum|présentation|präsentation|presentación|presentasi",
    /幻灯片|簡報|文档|文書|スライド|문서/,
  ],
  [
    "research",
    "research|investigate|find sources|look up|pesquis*|investiga*|araştır*|recherch*|riset",
    /调研|研究|調査|조사/,
  ],
  [
    "data",
    "data analysis|analyz*|analys*|analis*|analiz*|spreadsheet|csv|excel|dataset|dashboard|planilha",
    /分析|表格|분석/,
  ],
  [
    "media",
    "image*|video*|vídeo*|photo*|logo|illustration|draw|generate audio|imagem|görsel|resim|imagen*|gambar",
    /图片|圖片|视频|影片|画像|動画|이미지|동영상/,
  ],
  [
    "coding",
    "code|debug*|bug|python|typescript|javascript|repository|repo|refactor*|build an app|código|kod|kode",
    /代码|程式碼|コード|코드/,
  ],
  [
    "writing",
    "write|draft|rewrite|article|essay|blog post|escrev*|escrib*|rédig*|yaz|schreib*|tulis*",
    /撰写|撰寫|書いて|작성/,
  ],
] as const;
const rules = INTENTS.map(([category, terms, pattern]) => ({
  category,
  words: wordsPattern(terms.split("|")),
  pattern,
}));

export const chatIntent = (text: string) => {
  const prose = normalizedText(proseOf(text).slice(0, 1000));
  return (
    rules.find(({ words, pattern }) => words.test(prose) || pattern.test(prose))
      ?.category ?? "other"
  );
};
