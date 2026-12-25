import { notFound } from 'next/navigation';
import { getProject } from '@/lib/projects';
import { estadoEvidencias } from '@/lib/estadoNucleo';
import PanelClient from './PanelClient';

// Every project whose office service pushes a summary (a `panel` block in src/lib/projects.ts) has its executive panel.
export default async function ProjectPanelPage({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params;
  const project = getProject(slug);
  if (!project?.panel) notFound();
  // For Costa Arauco, the stages the team publishes in Entrada (read from the Núcleo).
  const actividades = project.evidencias?.estadoNucleo ? (await estadoEvidencias(project)).actividades : project.evidencias?.actividades ?? [];
  const etapas = actividades.filter(([, , tipo]) => tipo === 'Etapa').map(([label]) => label);
  return <PanelClient locale={locale} slug={project.slug} nombre={project.name} comunas={project.comunas} etapas={etapas} fotoPorServidor={!!project.evidencias?.env.raizId} />;
}
