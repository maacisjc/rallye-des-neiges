import type { Metadata, Viewport } from "next";

export const viewport: Viewport = {
  themeColor: "#020617",
};

export const metadata: Metadata = {
  title: "Admin — Rallye des Neiges",
  description: "Espace organisateur du Rallye des Neiges",
  manifest: "/admin-manifest.webmanifest",
  icons: {
    icon: "/icon-admin.png",
    apple: "/icon-admin.png",
  },
  appleWebApp: {
    capable: true,
    title: "Admin Rallye",
    statusBarStyle: "black-translucent",
  },
};

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
