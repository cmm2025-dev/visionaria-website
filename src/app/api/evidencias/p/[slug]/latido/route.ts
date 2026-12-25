import { NextRequest } from 'next/server';
import { latidoApp } from '@/lib/evidenciasRutas';

export const runtime = 'nodejs';

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  return latidoApp(req, (await params).slug);
}
