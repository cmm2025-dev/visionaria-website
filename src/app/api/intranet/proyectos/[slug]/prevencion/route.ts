import { NextRequest, NextResponse } from 'next/server';
import { getPanelSnapshot } from '@/lib/panelStore';
import { accesoCola, enviarACola } from '@/lib/libroCola';

export const runtime = 'nodejs';

/**
 * «Prevención» (Costa Arauco, E4): incidents with their measures, investigation and closing, for management and the
 * project's people administrators (never an external account). GET reads the office service's summary; POST leaves a
 * signed request (measure, verification, investigation, closing) in the libro's queue.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const a = await accesoCola(req, (await params).slug, ['gestion', 'personas']);
  if (a instanceof NextResponse) return a;
  try {
    const snapshot = await getPanelSnapshot(a.project);
    return NextResponse.json({ proyecto: a.project.name, generado: snapshot?.generado ?? null, sso: snapshot?.sso ?? null,
      solicitudes: (snapshot?.libro?.solicitudes ?? []).filter(s => s.accion?.startsWith('sso_')) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'unavailable' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const a = await accesoCola(req, (await params).slug, ['gestion', 'personas']);
  if (a instanceof NextResponse) return a;
  return enviarACola(req, a, ['sso_medida', 'sso_verificar', 'sso_investigacion', 'sso_cerrar']);
}
