import type { Metadata } from "next";
import type { ReactNode } from "react";
import { FeedbackToast } from "@/components/ui/feedback-toast";
import { CommandPaletteProvider } from "@/components/command-palette";
import { AccountProvider } from "@/components/account/session";
import { BaiduAnalytics } from "@/components/baidu-analytics";
import { ThemeProvider } from "@/components/theme/theme-provider";
import { brand } from "@/data/plugins";
import { indexableOrigin } from "@/lib/public-site";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import "./globals.css";

const siteTitle = `${brand.name} | ${brand.description}`;
const siteDescription = "面向 DeepSeek Harness 的独立社区插件指南。按任务搜索和浏览插件，了解安装条件、已知限制和项目来源。";
const siteOrigin = indexableOrigin();

export const metadata: Metadata = {
  ...(siteOrigin ? { metadataBase: new URL(siteOrigin) } : {}),
  title: siteTitle,
  description: siteDescription,
  robots: { index: false, follow: false },
  openGraph: {
    type: "website",
    locale: "zh_CN",
    siteName: brand.name,
    title: siteTitle,
    description: siteDescription,
  },
  twitter: {
    card: "summary_large_image",
    title: siteTitle,
    description: siteDescription,
  },
  icons: { icon: { url: "/brand/favicon.png", type: "image/png", sizes: "48x48" }, apple: { url: "/brand/apple-touch-icon.png", sizes: "180x180" } },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body id="top">
        <BaiduAnalytics />
        <ThemeProvider>
          <CommandPaletteProvider>
            <FeedbackToast>
              <AccountProvider>{children}</AccountProvider>
            </FeedbackToast>
          </CommandPaletteProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
