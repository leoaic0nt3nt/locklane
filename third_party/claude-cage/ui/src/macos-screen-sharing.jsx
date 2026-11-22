import React from "react";
import "./initialization.css";

const labels = { passed: "Принято", failed: "Не пройдено", unknown: "Ожидает проверки" };

export function ScreenSharingChecks({ checks = [], summary, status }) {
  const items = checks.length ? checks : status?.checks || [];
  const text = summary || status?.summary;
  if (!text && items.length === 0) return null;
  return <>
    {text && <p role="status">{text}</p>}
    {items.length > 0 && <ol className="initialization-checks" aria-label={"Результаты проверки на экране"}>
      {items.map(check => <li key={check.id}>
        <strong>{check.title} · {labels[check.state] || "Ожидает проверки"}</strong>
        <p>{check.evidence}</p>
        {check.state !== "passed" && check.remedy && <p>{check.remedy}</p>}
      </li>)}
    </ol>}
  </>;
}
