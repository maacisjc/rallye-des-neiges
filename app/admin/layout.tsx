import type { Metadata } from "next";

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
