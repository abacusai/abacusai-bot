/**
 * The line the app prints on a document whose figures the user asked the bot
 * to invent, in the page's own language, so a reader knows they are not real.
 */
export const SAMPLE_LABELS: Record<string, string> = {
  en: "Sample figures, for illustration only.",
  es: "Cifras de ejemplo, solo como ilustración.",
  pt: "Números de exemplo, apenas para ilustração.",
  fr: "Chiffres d'exemple, à titre indicatif uniquement.",
  de: "Beispielzahlen, nur zur Veranschaulichung.",
  it: "Cifre di esempio, solo a scopo illustrativo.",
  nl: "Voorbeeldcijfers, alleen ter illustratie.",
  pl: "Przykładowe dane, wyłącznie poglądowe.",
  tr: "Örnek rakamlar, yalnızca gösterim amaçlıdır.",
  id: "Angka contoh, hanya sebagai ilustrasi.",
  ja: "サンプルの数値です（説明用）。",
  ko: "예시 수치입니다(설명용).",
  zh: "示例数据，仅供说明。",
  "zh-tw": "示例數據，僅供說明。",
  hi: "ये नमूना आंकड़े हैं, केवल उदाहरण के लिए।",
  bn: "এগুলি নমুনা সংখ্যা, শুধু উদাহরণের জন্য।",
  ar: "أرقام توضيحية للمثال فقط.",
  he: "מספרים לדוגמה בלבד.",
  ur: "یہ نمونے کے اعداد ہیں، صرف مثال کے لیے۔",
  fa: "این ارقام نمونه هستند و فقط برای نمایش‌اند.",
};

/**
 * Puts the label on the page, in the page's language (`<html lang>`, English
 * when the app has none): under the document's heading, at the end of a cover
 * or a poster's foot (they are one fixed page), else at the top. Styled by
 * system.css (.sample-figures-note), so it survives the inline-style pass.
 * Self-contained: serialised with Function.prototype.toString.
 */
export function addSampleLabel(
  doc: Document,
  labels: Record<string, string>
): void {
  const tag = (doc.documentElement.lang || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  const text =
    (/^zh-(tw|hk|mo|hant)/.test(tag) ? labels["zh-tw"] : undefined) ??
    labels[tag.split("-")[0] ?? ""] ??
    labels.en ??
    "";
  const note = doc.createElement("p");
  note.className = "sample-figures-note";
  note.setAttribute("dir", "auto");
  note.textContent = text;
  const foot = doc.querySelector(".poster .foot");
  const cover = doc.querySelector(".cover");
  const head = doc.querySelector(".doc-head");
  if (foot != null) foot.appendChild(note);
  else if (cover != null) cover.appendChild(note);
  else if (head?.parentNode != null)
    head.parentNode.insertBefore(note, head.nextSibling);
  else {
    const top = doc.querySelector("main") ?? doc.body;
    top.insertBefore(note, top.firstChild);
  }
}
