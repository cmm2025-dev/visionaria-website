import { notFound } from 'next/navigation';
import { getProject } from '@/lib/projects';
import ComunicacionesClient from './ComunicacionesClient';

// Only a project whose office service keeps a libro de comunicaciones (a `comunicaciones` block in src/lib/projects.ts).
export default async function ComunicacionesPage({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params;
  const project = getProject(slug);
  if (!project?.comunicaciones || !project.panel) notFound();
  return <ComunicacionesClient locale={locale} slug={project.slug} nombre={project.name} />;
}
