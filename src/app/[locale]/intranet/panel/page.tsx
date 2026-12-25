import { redirect } from 'next/navigation';
import { PROYECTO_EVIDENCIAS_LEGADO } from '@/lib/projects';

// The panel moved inside its project's mini-site; keep old bookmarks (DPR Antofagasta's) working.
export default async function LegacyPanelPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  redirect(`/${locale}/intranet/proyectos/${PROYECTO_EVIDENCIAS_LEGADO}/panel`);
}
