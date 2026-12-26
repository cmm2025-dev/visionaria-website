import { NextRequest } from 'next/server';
import { faenasApp } from '@/lib/evidenciasRutas';

export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  return faenasApp(req, (await params).slug);
}
