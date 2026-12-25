import { NextRequest, NextResponse } from 'next/server';
import { getPanelSnapshot } from '@/lib/panelStore';
import { accesoCola, enviarACola } from '@/lib/libroCola';

export const runtime = 'nodejs';

/**
 * «Comunicaciones» (Costa Arauco, E2.4): the libro de comunicaciones for management. GET reads it from the summary the
 * office service pushes (the office database is never exposed). POST leaves a signed request in the project's queue:
 * the service applies it, or refuses it, in its next cycle, and the result comes back in the summary.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const a = await accesoCola(req, (await params).slug, ['gestion']);
  if (a instanceof NextResponse) return a;
  try {
    const snapshot = await getPanelSnapshot(a.project);
    return NextResponse.json({ proyecto: a.project.name, email: a.email, generado: snapshot?.generado ?? null, libro: snapshot?.libro ?? null },
      { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'unavailable' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const a = await accesoCola(req, (await params).slug, ['gestion']);
  if (a instanceof NextResponse) return a;
  return enviarACola(req, a, ['registrar', 'estado', 'nota', 'expediente']);
}
