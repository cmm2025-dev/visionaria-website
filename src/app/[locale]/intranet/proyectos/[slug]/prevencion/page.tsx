import { notFound } from 'next/navigation';
import { getProject } from '@/lib/projects';
import PrevencionClient from './PrevencionClient';

// Only a project whose app has the prevention module and whose office service keeps the libro (to receive requests).
export default async function PrevencionPage({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params;
  const project = getProject(slug);
  if (!project?.evidencias?.sso || !project.comunicaciones || !project.panel) notFound();
  return <PrevencionClient locale={locale} slug={project.slug} nombre={project.name} />;
}
