import { dispatch } from "@/server/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Params = { params: Promise<{ path: string[] }> };
const handle = async (req: Request, { params }: Params) => dispatch(req, (await params).path);

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
