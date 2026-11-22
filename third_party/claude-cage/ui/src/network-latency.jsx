import React, { useEffect, useState } from "react";
import { Activity } from "lucide-react";
import { api } from "./api";

export function NetworkLatency({ enabled, revision, selected }) {
  const [sample, setSample] = useState(null),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false,
      timer;
    const measure = async () => {
      try {
        const proxy = await api("/proxy");
        if (cancelled) return;
        if (!proxy.active || !proxy.running || !proxy.selected) {
          setSample({ label: "Задержка", detail: "Текущие агенты не подключены" });
        } else {
          const result = await api("/proxy/delay", { node_id: proxy.selected });
          if (cancelled) return;
          const current = await api("/proxy");
          if (cancelled) return;
          if (
            !current.active ||
            !current.running ||
            current.selected !== proxy.selected ||
            current.revision !== proxy.revision
          ) {
            setSample(null);
          } else if (Number.isFinite(result.delay) && result.delay > 0) {
            setSample({
              label: `${Math.round(result.delay)} ms`,
              detail:
                "HTTP-обратные задержки на текущих узлах до www.gstatic.com, обычно не включающие в себя задержки, не означают времени, которое требуется для начала работы веб-страницы.",
            });
          } else {
            setSample({
              label: "Задержка не доступна",
              detail: "Не удалось проверить скорость текущего узла, нажмите на повторное испытание",
            });
          }
        }
      } catch {
        if (!cancelled)
          setSample({
            label: "Задержка не доступна",
            detail: "Не удалось измерить задержку текущего узла, нажмите на повторный тест",
          });
      } finally {
        if (!cancelled) timer = setTimeout(measure, 30000);
      }
    };
    measure();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [enabled, revision, selected, retry]);
  return (
    <button
      className="status-latency"
      aria-label={`Задержка в сети:${enabled ? sample?.label || "Проверка" : "Не подключенные"}`}
      title={
        enabled
          ? sample?.detail || "Некоторые из них обнаруживают задержку в сети в текущем узле."
          : "Экология запуска и подключения агентов, обнаружение задержек сети"
      }
      disabled={!enabled}
      onClick={() => {
        setSample(null);
        setRetry((value) => value + 1);
      }}
    >
      <Activity size={12} />
      <span>{enabled ? sample?.label || "Продолжение..." : "Задержка"}</span>
    </button>
  );
}
