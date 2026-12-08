"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { LoginButton } from "./login-dialog";
import { readLastLoginDestination, useAccount } from "./session";

export function AuthErrorActions({ suspended, supportEmail }: {
  suspended: boolean;
  supportEmail: string | null;
}) {
  const { session } = useAccount();
  const loginAvailable = session.status === "ready" ? session.data.loginAvailable : true;

  return (
    <div className="status-page-actions">
      {!suspended && loginAvailable && (
        <LoginButton destination={readLastLoginDestination} loginAvailable variant="default">
          重新登录
        </LoginButton>
      )}
      {supportEmail ? (
        <Button asChild variant={suspended ? "default" : "outline"}>
          <a href={`mailto:${supportEmail}?subject=${encodeURIComponent(suspended ? "账号停用复核" : "登录失败求助")}`}>
            发邮件联系维护者
          </a>
        </Button>
      ) : (
        <Button asChild variant={suspended ? "default" : "outline"}>
          <Link href="/support#requests">查看登录求助方式</Link>
        </Button>
      )}
      <Button asChild variant="ghost"><Link href="/#plugins">返回目录</Link></Button>
    </div>
  );
}
