import { NextRequest, NextResponse } from 'next/server';
import { isPanelSnapshot, projectForPanelToken, savePanelSnapshot } from '@/lib/panelStore';

export const runtime = 'nodejs';

/**
 * Each project's office service pushes its summary here; nothing else writes a panel. The token says which project it
 * is (every project has its own), so a service can only ever write its own project's panel.
 */
export async function POST(req: NextRequest) {
  const auth = req.headers.get('authorization') ?? '';
  const project = auth.startsWith('Bearer ') ? projectForPanelToken(auth.slice(7)) : null;
  if (!project) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 });
  }
  if (!isPanelSnapshot(body)) return NextResponse.json({ error: 'invalid summary' }, { status: 400 });
  await savePanelSnapshot(project, body);
  return NextResponse.json({ ok: true, proyecto: project.slug, registros: body.registros.length });
}
