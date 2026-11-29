import type { Decision, Report, Summary } from "../shared/model";
import type { BadgeTone } from "./ui";

/**
 * 카드 제목 줄의 위험 배지. 화면 글자는 i18n 키로만 들고, 그리는 쪽이 번역한다(테스트가 번역 없이 돌게).
 * 배지는 '천천히 읽어야 할 이유'만 담는다. 배지가 없는 카드는 빨리 넘겨도 된다는 신호라, 종류·파일 수 같은 정보는 넣지 않는다.
 */
export interface BadgeSpec {
  key: "assumption" | "assumptionCount" | "costly" | "irreversible" | "watchOut" | "destructive" | "blocked" | "unverified";
  tone: BadgeTone;
  count?: number;
}

export function hasAssumption(decision: Decision): boolean {
  return decision.restsOnAssumption || decision.evidence.some((item) => item.basis === "assumption");
}

/** 결정 한 건 또는 여러 건의 배지. 여러 건이면 같은 배지를 한 번만 단다. 되돌릴 수 없음이 있으면 되돌리기 어려움은 뺀다. */
export function decisionBadges(decisions: readonly Decision[]): BadgeSpec[] {
  const badges: BadgeSpec[] = [];
  if (decisions.some(hasAssumption)) badges.push({ key: "assumption", tone: "warning" });
  if (decisions.some((item) => item.reversible === "irreversible")) badges.push({ key: "irreversible", tone: "danger" });
  else if (decisions.some((item) => item.reversible === "costly")) badges.push({ key: "costly", tone: "danger" });
  return badges;
}

/** 요약이 짚은 '놓치면 안 되는 것'(확인하지 않은 가정, 다른 워크스페이스와 겹침). 요약을 펼치지 않아도 있다는 것은 보이게 한다. */
export function summaryBadges(summary: Summary | null): BadgeSpec[] {
  const count = summary?.status === "done" ? (summary.result?.watchOut.length ?? 0) : 0;
  return count ? [{ key: "watchOut", tone: "warning", count }] : [];
}

/** 확인할 결정 묶음. 일은 이미 진행됐으므로 가정에 기댄 결정이 몇 건인지가 먼저 볼 곳을 알려 준다. */
export function reviewBadges(decisions: readonly Decision[]): BadgeSpec[] {
  const assumed = decisions.filter(hasAssumption).length;
  const badges: BadgeSpec[] = assumed ? [{ key: "assumptionCount", tone: "warning", count: assumed }] : [];
  if (decisions.some((item) => item.reversible === "irreversible")) badges.push({ key: "irreversible", tone: "danger" });
  else if (decisions.some((item) => item.reversible === "costly")) badges.push({ key: "costly", tone: "danger" });
  return badges;
}

/** 작업 보고. 막혔으면 사람이 길을 터 줘야 하고, 코디네이터가 대화와 맞춰 보지 못했으면 보고만 믿고 닫으면 안 된다. */
export function reportBadges(report: Report): BadgeSpec[] {
  const badges: BadgeSpec[] = [];
  if (report.status === "blocked") badges.push({ key: "blocked", tone: "danger" });
  if (report.review?.verdict === "needsPerson") badges.push({ key: "unverified", tone: "warning" });
  return badges;
}
