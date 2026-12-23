import type { Metadata } from "next";
import "@/styles/landing-tokens.css";

export const metadata: Metadata = {
  title: "9todo — 멀티태스커를 위한 타임박스 플래너",
  description:
    "하루 9칸, 제약이 만드는 우선순위. 할 일을 시간에 넣는 것만으로 집중력이 달라집니다. 가입 없이 바로 시작하세요.",
  openGraph: {
    type: "website",
    locale: "ko_KR",
    siteName: "9todo",
    title: "9todo — 멀티태스커를 위한 타임박스 플래너",
    description:
      "하루 9칸, 제약이 만드는 우선순위. 할 일을 시간에 넣는 것만으로 집중력이 달라집니다.",
    url: "https://9todo.app/",
    images: [
      {
        url: "https://9todo.app/og_9todo.jpg",
        width: 1200,
        height: 630,
        alt: "9todo — 멀티태스커를 위한 타임박스 플래너",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "9todo — 멀티태스커를 위한 타임박스 플래너",
    description:
      "하루 9칸, 제약이 만드는 우선순위. 할 일을 시간에 넣는 것만으로 집중력이 달라집니다.",
    images: ["https://9todo.app/og_9todo.jpg"],
  },
  alternates: {
    canonical: "/",
  },
};

/**
 * 이미 앱을 쓰고 있는 사람(이 기기에 데이터나 동기화 키가 있음)은 랜딩을 건너뛰고 바로 대시보드로.
 * 홈 화면 아이콘이 "/"로 열려도 매번 랜딩을 거치지 않게 한다. 랜딩을 보고 싶으면 /?home
 */
const RETURNING_USER_REDIRECT = `(function(){try{
if(/[?&]home\\b/.test(location.search))return;
var k=localStorage.getItem('9todo_sync_key');
var s=localStorage.getItem('9todo_state');
if(k||(s&&s.length>200)){location.replace('/dashboard');}
}catch(e){}})();`;

export default function LandingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div id="landing-layout" className="landing">
      <script dangerouslySetInnerHTML={{ __html: RETURNING_USER_REDIRECT }} />
      {children}
    </div>
  );
}
