import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./widget.css";

export const metadata: Metadata = {
  title: "お問い合わせ | ボタニカ",
  robots: { index: false, follow: false },
};

export default function WidgetLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
