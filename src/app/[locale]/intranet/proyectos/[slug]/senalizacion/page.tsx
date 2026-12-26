import { notFound } from 'next/navigation';
import { getProject, senalizacionDe } from '@/lib/projects';
import SenalizacionClient from './SenalizacionClient';

// Only a project whose app has the signage module and whose office service keeps the libro (to receive requests).
export default async function SenalizacionPage({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params;
  const project = getProject(slug);
  if (!senalizacionDe(project) || !project?.evidencias || !project.comunicaciones || !project.panel) notFound();
  return <SenalizacionClient locale={locale} slug={project.slug} nombre={project.name} />;
}
