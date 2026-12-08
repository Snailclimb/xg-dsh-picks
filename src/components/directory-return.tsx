"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import ArrowLeft from "kubai-icons-react/icons/arrow-left";
import { prepareDirectoryReturn } from "@/lib/directory-position";
import { returnDirectoryHref } from "@/lib/plugin-links";

export function DirectoryReturn({ search }: { search: string }) {
  const router = useRouter();
  const href = returnDirectoryHref(search);
  return <Link className="back-link" href={href} prefetch={false} onNavigate={(event) => {
    if (!prepareDirectoryReturn(search)) return;
    event.preventDefault();
    router.push(href, { scroll: false });
  }}><ArrowLeft size={20} variant="soft" trigger="none" /> 返回目录</Link>;
}
