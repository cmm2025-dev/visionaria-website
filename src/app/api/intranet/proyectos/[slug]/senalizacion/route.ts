import { NextRequest, NextResponse } from 'next/server';
import { getPanelSnapshot } from '@/lib/panelStore';
import { accesoCola, enviarACola } from '@/lib/libroCola';
import { senalizacionDe } from '@/lib/projects';
import { ubicacionDelCatalogo, ubicacionesDelCatalogo } from '@/lib/evidenciasRutas';

export const runtime = 'nodejs';

/**
 * «Señalización» (Costa Arauco, E5): signage plans per worksite with their versions, road-work authorizations (ATR),
 * field records and observations, for management only (never an external account). GET reads the office service's
 * summary; POST leaves a signed request (plan or new version, ATR, annulment, closing) in the libro's queue.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const a = await accesoCola(req, (await params).slug, ['gestion']);
  if (a instanceof NextResponse) return a;
  const s = senalizacionDe(a.project);
  if (!s) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  try {
    const [snapshot, ubicaciones] = await Promise.all([getPanelSnapshot(a.project), ubicacionesDelCatalogo(a.project, a.project.comunas)]);
    return NextResponse.json({ proyecto: a.project.name, generado: snapshot?.generado ?? null, senalizacion: snapshot?.senalizacion ?? null,
      ubicaciones, tipologias: s.tipologias, zonas: s.zonas,
      solicitudes: (snapshot?.libro?.solicitudes ?? []).filter(x => x.accion?.startsWith('pss_')) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'unavailable' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const a = await accesoCola(req, (await params).slug, ['gestion']);
  if (a instanceof NextResponse) return a;
  const s = senalizacionDe(a.project);
  if (!s) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return enviarACola(req, a, ['pss_plan', 'pss_atr', 'pss_anular_atr', 'pss_cerrar'], async entrada => {
    // A new plan: the location must be in the catalogue, in a front that takes a plan; its zone comes from there.
    if (entrada.accion !== 'pss_plan' || entrada.plan) return entrada;
    const u = await ubicacionDelCatalogo(a.project, String(entrada.ubicacion ?? ''));
    if (!u) throw new Error('La ubicación no está en el catálogo.');
    // A front without plans (CPD, indoors) takes one only for a worksite marked «afecta la vía» (ES-002 §6.5, decision 2).
    if (!s.zonas.includes(u.zona) && entrada.afecta_via !== true) throw new Error(`El frente ${u.zona} no lleva plan de señalización, salvo una faena marcada «afecta la vía».`);
    return { ...entrada, ubicacion: u.codigo, zona: u.zona };
  });
}
