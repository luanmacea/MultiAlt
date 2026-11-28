export type ToastTone = "info" | "success" | "warn" | "error";

/**
 * O tom do toast é deduzido do próprio texto da mensagem, porque a maioria dos
 * call sites chama `addToast(tr("..."))` — ou seja, entrega a frase **já
 * traduzida**, sem a chave. Por isso os marcadores existem em cada idioma
 * completo do app: procurar só por "failed"/"saved" faria todo erro em
 * português cair como `info`.
 *
 * Um idioma sem marcador aqui não quebra nada — cai em `info`, que é o padrão.
 */
const ERROR = [
  // inglês
  "error",
  "failed",
  // português
  "erro",
  "falhou",
  "falha",
  "não foi possível",
  "nao foi possivel",
  // alemão
  "fehler",
  "fehlgeschlagen",
  "konnte nicht",
  // espanhol ("error" já vem do inglês)
  "falló",
  "fallid",
  "no se pudo",
  // alemão
  "fehler",
  "fehlgeschlagen",
  "konnte nicht",
  "konnten nicht",
  "nicht möglich",
  "fehlschlug",
  // francês
  "erreur",
  "échec",
  "échou",
  "impossible",
  "n'a pas pu",
  "n'ont pas pu",
  "pas réussi",
  "ne s'est pas",
  // árabe
  "خطأ",
  "أخطاء",
  "الأخطاء",
  "فشل",
  "فاشل",
  "تعذر",
  "تعذّر",
  // russo
  "ошибк",
  "ошибок",
  "сбой",
  "сбоя",
  "не удалось",
  "не удались",
  "невозможно",
  "не получилось",
  "не принял",
  "выполнена не полностью",
  "ответил",
  "недоступн",
  "не найден",
  "повторить неудав",
  "неудачн",
  "не прошл",
  // turco
  "hata",
  "başarısız",
  "emedi",
  "amadı",
  // indonésio
  "gagal",
  "kesalahan",
  "tidak dapat",
  "tidak bisa",
  // chinês
  "错误",
  "失败",
  "无法",
  "未能",
  // japonês
  "失敗",
  "エラー",
  "できませんでした",
  "できません",
  "不可能",
  // coreano
  "오류",
  "실패",
  // italiano (leva de 19/11/2026)
  "errore",
  "errori",
  "non riuscit",
  "non è riuscit",
  "non sono riuscit",
  // polonês (leva de 19/11/2026)
  "błąd",
  "błęd",
  "nie udało",
  "nie powiodł",
  // ucraniano (leva de 19/11/2026)
  "помилк",
  "помилок",
  "не вдал",
  "невдал",
  "збій",
  // vietnamita (leva de 19/11/2026)
  "lỗi",
  "thất bại",
  "không thể",
  // tailandês (leva de 19/11/2026)
  "ข้อผิดพลาด",
  "ล้มเหลว",
  "ไม่สำเร็จ",
  "ไม่สามารถ",
  // hindi (leva de 19/11/2026)
  "त्रुटि",
  "विफल",
  "नहीं हो सका",
  "नहीं हो सकी",
  "नहीं हो सके",
  "नहीं सका",
  "नहीं सके",
  "नहीं पाया",
  "नहीं मिल",
  // filipino (leva de 19/11/2026)
  "error",
  "nabigo",
  "hindi nagawa",
  "hindi magawa",
  // chinês tradicional (leva de 19/11/2026)
  "錯誤",
  "失敗",
  "無法",
  "未能",
  "error",
  "未接受",
  "未完成",
];
const SUCCESS = [
  "saved",
  "updated",
  "launched",
  "started",
  "salv",
  "atualizad",
  "iniciad",
  "gespeichert",
  "aktualisiert",
  "gestartet",
  // espanhol ("iniciad" já vem do português)
  "guardad",
  "actualizad",
  // francês
  "enregistr",
  "mis à jour",
  "mise à jour",
  "mises à jour",
  "lancé",
  "démarr",
  "sauvegard",
  // árabe
  "تم حفظ",
  "تم الحفظ",
  "حفظ",
  "محفوظ",
  "حُفظ",
  "تم تحديث",
  "تم التحديث",
  "آخر تحديث",
  "محدّث",
  "غّل",
  "غَّل",
  "غِّل",
  "تم تشغيل",
  "تم إطلاق",
  "بدأ",
  "تم بدء",
  "تم البدء",
  "البدء",
  // russo
  "сохран",
  "обновлен",
  "обновлён",
  "запущен",
  "готово",
  "успешн",
  "начало работы",
  "зайдут",
  // turco
  "kaydedil",
  "kayıtlı",
  "kaydett",
  "başlatıl",
  "başlattı",
  "başlad",
  "güncellen",
  "başlark",
  // indonésio
  "nyimpan",
  "memperbarui",
  "simpan",
  "perbarui",
  "dimulai",
  "diluncurkan",
  "berhasil",
  // chinês
  "已保存",
  "已更新",
  "已启动",
  "已开始",
  "保存的",
  "保存到",
  "保存在",
  "保存了",
  "未保存",
  "启动的",
  "将启动",
  "将同时启动",
  "启动此",
  "启动了",
  "由此应用启动",
  "由 multialt 启动",
  "为你保存",
  "逐个启动",
  "界面启动",
  "终端启动",
  "开始使用",
  "更新后的",
  "更新时间",
  "立即保存",
  "不能保存",
  "会保存为",
  "没有保存",
  "账号保存",
  "可以保存",
  "先保存",
  "位置按窗口的相对位置保存",
  "随账号一起保存",
  // japonês
  "保存",
  "更新",
  "起動済",
  "起動し",
  "開始",
  "成功",
  "はじめに",
  // coreano
  "저장",
  "업데이트",
  "시작",
  "실행",
  // italiano (leva de 19/11/2026)
  "salvat",
  "aggiornat",
  "avviat",
  "per iniziare",
  // polonês (leva de 19/11/2026)
  "zapisywana",
  "zapisywane",
  "zapisywany",
  "zapisan",
  "zapisano",
  "zaktualizowan",
  "uruchomion",
  "rozpoczęt",
  "wystartowan",
  // ucraniano (leva de 19/11/2026)
  "початок роботи",
  "збережен",
  "оновлен",
  "запущен",
  "готово",
  "успішно",
  // vietnamita (leva de 19/11/2026)
  "đã lưu",
  "đã cập nhật",
  "đã khởi chạy",
  "đã bắt đầu",
  "đã khởi động",
  "thành công",
  "được lưu",
  "chưa lưu",
  "được khởi chạy",
  "khởi chạy bởi",
  "do multialt khởi chạy",
  "do ứng dụng này khởi chạy",
  // tailandês (leva de 19/11/2026)
  "บันทึก",
  "อัปเดต",
  "เปิดแล้ว",
  "เริ่ม",
  "สำเร็จ",
  "เปิดโดย",
  "จะเปิด",
  "เปิดทีละ",
  // hindi (leva de 19/11/2026)
  "सेव",
  "अपडेट",
  "शुरू हुआ",
  "शुरू हुई",
  "शुरू हुए",
  "शुरू हो",
  "शुरू किया",
  "शुरू की",
  "लॉन्च",
  // filipino (leva de 19/11/2026)
  "na-save",
  "na-update",
  "na-launch",
  "nasimulan",
  "nagsimula",
  "nai-save",
  "nase-save",
  "pagsisimula",
  "ila-launch",
  "sinimulan",
  "naka-save",
  // chinês tradicional (leva de 19/11/2026)
  "已儲存",
  "已更新",
  "已啟動",
  "已開始",
  "儲存",
  "啟動",
  "開始使用",
  "更新後",
];
// "aviso" serve ao português e ao espanhol.
const WARN = [
  "warning",
  "aviso",
  "warnung",
  "advertencia",
  // francês, árabe, russo, turco, indonésio, chinês, japonês e coreano
  "avertissement",
  "تحذير",
  "предупрежд",
  "внимание",
  "uyarı",
  "peringatan",
  "警告",
  "경고",
  // italiano (leva de 19/11/2026)
  "avviso",
  "avvisi",
  "attenzione",
  // polonês (leva de 19/11/2026)
  "ostrzeż",
  "ostrzega",
  // ucraniano (leva de 19/11/2026)
  "попереджен",
  "увага",
  // vietnamita (leva de 19/11/2026)
  "cảnh báo",
  // tailandês (leva de 19/11/2026)
  "คำเตือน",
  // hindi (leva de 19/11/2026)
  "चेतावनी",
  "चेतावनिय",
  // filipino (leva de 19/11/2026)
  "babala",
  // chinês tradicional (leva de 19/11/2026)
  "警告",
];

export function toneFromMessage(message: string): ToastTone {
  const lower = message.toLowerCase();
  if (ERROR.some((m) => lower.includes(m))) return "error";
  if (SUCCESS.some((m) => lower.includes(m))) return "success";
  if (WARN.some((m) => lower.includes(m))) return "warn";
  return "info";
}

/** Classes Tailwind de um tom: a bolinha e o texto. */
export interface ToneStyle {
  dot: string;
  text: string;
}

/**
 * A paleta do feedback de ação, uma só para todo o app: o Console de launch
 * (`ChooseGameScreen`), a fila de toasts (`App`) e a linha de estado do rodapé
 * (`StatusBar`) pintam o mesmo tom com a mesma cor. Enquanto este mapa vivia
 * dentro do Console, o toast não tinha condicional de estilo nenhuma — erro e
 * sucesso saíam visualmente idênticos.
 *
 * `info` é deliberadamente neutro (as cores do painel): a maioria das mensagens
 * cai nele, e colorir tudo tiraria o sentido de colorir as outras.
 */
export const TONE_STYLES: Record<ToastTone, ToneStyle> = {
  info: { dot: "bg-[var(--panel-muted)]", text: "text-[var(--panel-fg)]" },
  success: { dot: "bg-emerald-500", text: "text-emerald-400" },
  warn: { dot: "bg-amber-500", text: "text-amber-400" },
  error: { dot: "bg-red-500", text: "text-red-400" },
};
