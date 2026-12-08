import { contributionLevels, type ContributionLevel } from "@/lib/contributions";

export function ContributionBadge({ level, size = 16 }: { level: ContributionLevel; size?: 16 | 24 }) {
  const icon = "/community-badges/a-" + level + (size === 16 ? "-small" : "") + ".svg";
  return <span className="contribution-badge">
    {/* eslint-disable-next-line @next/next/no-img-element -- The local SVG is already sized for the badge. */}
    <img src={icon} width={size} height={size} alt="" aria-hidden="true" />
    <span>{contributionLevels[level]}</span>
  </span>;
}
