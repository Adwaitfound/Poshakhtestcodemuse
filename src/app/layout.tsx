import type { Metadata, Viewport } from "next";
import { Toaster } from "react-hot-toast";
import { AuthProvider } from "@/context/AuthProvider";
import { NotificationProvider } from "@/context/NotificationProvider";
import ErrorBoundary from "@/components/ErrorBoundary";
import NotificationStack from "@/components/NotificationStack";
import PhotoViewerHost from "@/components/PhotoViewerHost";
import { Cormorant_Garamond, Manrope } from "next/font/google";
import "./globals.css";

const manrope = Manrope({ subsets: ["latin"], variable: "--font-manrope", display: "swap" });
const cormorant = Cormorant_Garamond({ subsets: ["latin"], weight: ["500","600","700"], variable: "--font-cormorant", display: "swap" });

export const metadata: Metadata = {
  title: "Poshakh Stock Manager",
  description: "Manage your fashion business inventory, orders, and production",
  manifest: "/manifest.json",
};

// Some Indian ISPs block supabase.co, so public storage photos are loaded through
// the app's /sb-storage rewrite (next.config.mjs) instead of directly.
const STORAGE_LINK_REWRITE = `(function(){
var re=/^https:\\/\\/rhlwcjfryuivtlbrgnae\\.supabase\\.co\\/storage\\/v1\\/object\\/public\\//;
function fix(v){return typeof v==='string'&&re.test(v)?v.replace(re,'/sb-storage/'):v}
var set=Element.prototype.setAttribute;
Element.prototype.setAttribute=function(n,v){if(n==='src'||n==='href')v=fix(v);return set.call(this,n,v)};
[[HTMLImageElement,'src'],[HTMLAnchorElement,'href']].forEach(function(p){
var d=Object.getOwnPropertyDescriptor(p[0].prototype,p[1]);if(!d||!d.set)return;
Object.defineProperty(p[0].prototype,p[1],{configurable:true,enumerable:d.enumerable,get:d.get,set:function(v){d.set.call(this,fix(v))}})});
})();`

export const viewport: Viewport = {
  themeColor: "#084734",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: STORAGE_LINK_REWRITE }} />
      </head>
      <body className={`${manrope.variable} ${cormorant.variable} d-ui font-sans antialiased`}>
        <NotificationProvider>
          <AuthProvider>
            <ErrorBoundary>
              <NotificationStack />
              {children}
              <Toaster position="top-center" />
              <PhotoViewerHost />
            </ErrorBoundary>
          </AuthProvider>
        </NotificationProvider>
      </body>
    </html>
  );
}
