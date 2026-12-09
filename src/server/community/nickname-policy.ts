import terms from "./moderation-terms.json";

// Normalize only the comparison key so accepted names keep their original spelling.
function matchKey(value: string) {
  return value.normalize("NFKC").toLowerCase()
    .replace(/[\p{Default_Ignorable_Code_Point}\p{M}\p{P}\p{S}\s]/gu, "");
}

const blockedTerms = [
  ...Object.values(terms.nicknameOnlyContains).flat(),
  ...Object.values(terms.nicknameBlockAndCommentReview).flat(),
  ...(process.env.COMMUNITY_NICKNAME_BLOCKLIST ?? "").split(/[,，\n]/),
].map(matchKey).filter(Boolean);

const reservedNames = new Set(terms.nicknameExact.map(matchKey));

export function matchesNicknameTerms(name: string) {
  const key = matchKey(name);
  return reservedNames.has(key) || blockedTerms.some(term => key.includes(term));
}

const commentGroups = Object.entries({ ...terms.nicknameBlockAndCommentReview, ...terms.commentReviewOnly })
  .map(([label, phrases]) => ({ label, phrases: phrases.map(matchKey) }));

export function commentReviewLabels(body: string) {
  const key = matchKey(body);
  return commentGroups.filter(group => group.phrases.some(phrase => key.includes(phrase))).map(group => group.label);
}
