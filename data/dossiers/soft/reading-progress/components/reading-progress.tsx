"use client";

import { useEffect, useState } from "react";

export function ReadingProgress({
  articleId,
  label = "Läsförlopp",
}: {
  articleId: string;
  label?: string;
}) {
  const [progress, setProgress] = useState<number | null>(null);

  useEffect(() => {
    const article = document.getElementById(articleId);
    if (!article) {
      setProgress(null);
      return;
    }

    let frame = 0;
    function measure() {
      if (!article) return;
      const { top, height } = article.getBoundingClientRect();
      const distance = height - window.innerHeight;
      const ratio = distance > 0 ? Math.max(0, -top) / distance : Number(top <= 0);
      setProgress(Math.round(Math.min(1, ratio) * 100));
    }

    function onLayoutChange() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    }

    const observer = new ResizeObserver(onLayoutChange);
    observer.observe(article);
    observer.observe(document.body);
    window.addEventListener("scroll", onLayoutChange, { passive: true });
    window.addEventListener("resize", onLayoutChange);
    onLayoutChange();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("scroll", onLayoutChange);
      window.removeEventListener("resize", onLayoutChange);
    };
  }, [articleId]);

  if (progress === null) return null;
  return (
    <div className="flex items-center gap-3 text-sm">
      <progress
        aria-label={label}
        value={progress}
        max={100}
        className="h-1 min-w-0 flex-1 accent-current"
      />
      <span className="tabular-nums" aria-hidden="true">{progress} %</span>
    </div>
  );
}
