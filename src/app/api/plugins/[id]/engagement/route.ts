import { engagementGet, engagementPut, recordRead } from "@/server/community/social-handlers";
export const GET = engagementGet("plugin");
export const PUT = engagementPut("plugin");
export const POST = recordRead;
