"use client";

import { Button } from "@/components/ui/button";

export default function ReportsError({ reset }: { reset: () => void }) {
  return <section className="admin-card" role="alert">
    <h1 className="admin-card-title">社区审核暂时无法加载</h1>
    <p className="admin-section-description">请稍后重试。如果仍无法打开，请联系站点维护者检查服务。</p>
    <Button onClick={reset}>重新加载</Button>
  </section>;
}
