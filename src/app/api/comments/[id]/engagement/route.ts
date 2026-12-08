import { engagementGet, engagementPut } from "@/server/community/social-handlers";
export const GET = engagementGet("comment");
export const PUT = engagementPut("comment");
