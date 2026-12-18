import { ACTIONS_KNOWLEDGE_ARTICLES } from "./actions";
import { BENEFITS_KNOWLEDGE_ARTICLES } from "./benefits";
import { BILLING_ADMIN_KNOWLEDGE_ARTICLES } from "./billing-admin";
import type {
  PlatformKnowledgeArticle,
  PlatformKnowledgeModuleKey,
} from "./contract";
import { FIVE_S_KNOWLEDGE_ARTICLES } from "./five-s";
import { GEMBA_KNOWLEDGE_ARTICLES } from "./gemba";
import { MATURITY_KNOWLEDGE_ARTICLES } from "./maturity";
import { PEOPLE_KNOWLEDGE_ARTICLES } from "./people";
import { PROBLEM_SOLVING_KNOWLEDGE_ARTICLES } from "./problem-solving";
import { PROJECTS_KNOWLEDGE_ARTICLES } from "./projects";
import { RECOGNITION_KNOWLEDGE_ARTICLES } from "./recognition";
import { SKILLS_KNOWLEDGE_ARTICLES } from "./skills";
import { SUGGESTIONS_KNOWLEDGE_ARTICLES } from "./suggestions";
import { TRAINING_KNOWLEDGE_ARTICLES } from "./training";

export const WORKSPACE_PRODUCT_KNOWLEDGE_MAX_CHARS = 4_000;

type SelectableArticle = Pick<
  PlatformKnowledgeArticle,
  "id" | "module" | "title" | "purpose" | "facts"
> & {
  fields: readonly { name: string; purpose: string; constraints: string }[];
};

const bundles: readonly {
  articles: readonly SelectableArticle[];
  matches: RegExp;
}[] = [
  {
    articles: ACTIONS_KNOWLEDGE_ARTICLES,
    matches: /\b(actions?|action planner|overdue tasks?)\b/g,
  },
  {
    articles: PROJECTS_KNOWLEDGE_ARTICLES,
    matches: /\b(projects?|charters?|tollgates?)\b/g,
  },
  {
    articles: PROBLEM_SOLVING_KNOWLEDGE_ARTICLES.map((article) => ({
      ...article,
      module: "problem_solving",
    })),
    matches:
      /\b(problem.solving|pps|5 whys?|fishbone|hypotheses|hypothesis|root causes?)\b/g,
  },
  {
    articles: SUGGESTIONS_KNOWLEDGE_ARTICLES,
    matches: /\b(suggestions?|ideas?|review queue)\b/g,
  },
  { articles: FIVE_S_KNOWLEDGE_ARTICLES, matches: /\b(5\s*-?\s*s|five.s)\b/g },
  { articles: GEMBA_KNOWLEDGE_ARTICLES, matches: /\b(gemba|walks?)\b/g },
  {
    articles: MATURITY_KNOWLEDGE_ARTICLES,
    matches: /\b(maturity|official results?)\b/g,
  },
  {
    articles: SKILLS_KNOWLEDGE_ARTICLES.map((article) => ({
      ...article,
      module: "skills",
    })),
    matches: /\b(skills?|competenc(?:y|ies)|skills? matrix)\b/g,
  },
  {
    articles: TRAINING_KNOWLEDGE_ARTICLES,
    matches: /\b(training|courses?|qualifications?)\b/g,
  },
  {
    articles: PEOPLE_KNOWLEDGE_ARTICLES,
    matches: /\b(people|directory|members?|job functions?)\b/g,
  },
  {
    articles: RECOGNITION_KNOWLEDGE_ARTICLES,
    matches: /\b(recognition|kudos|awards?)\b/g,
  },
  {
    articles: BENEFITS_KNOWLEDGE_ARTICLES,
    matches: /\b(benefits?|savings|validated value)\b/g,
  },
  {
    articles: BILLING_ADMIN_KNOWLEDGE_ARTICLES,
    matches: /\b(billing|subscriptions?|invoices?|credits)\b/g,
  },
];

type WorkspaceProductModule = {
  module: PlatformKnowledgeModuleKey;
  title: string;
  purpose: string;
  facts: string[];
  fields?: { name: string; purpose: string; constraints: string }[];
};

const overview = (articles: readonly SelectableArticle[]) =>
  articles.find((article) => article.id.endsWith(".overview")) ?? articles[0];

function words(value: string) {
  return value.toLowerCase().match(/[a-z\d]{3,}/g) ?? [];
}

export function selectWorkspaceProductKnowledge(message: string) {
  const query = message.toLowerCase().slice(0, 8_000);
  const tokens = new Set(words(query));
  const score = (value: string) =>
    words(value).filter((word) => tokens.has(word)).length;
  const matched = bundles
    .map((bundle) => ({
      ...bundle,
      count: new Set(query.match(bundle.matches) ?? []).size,
    }))
    .filter(({ count }) => count > 0)
    .sort((left, right) => right.count - left.count);
  const candidates = matched.length ? matched : bundles.slice(0, 3);
  const result: { modules: WorkspaceProductModule[]; truncated: boolean } = {
    modules: [],
    truncated: candidates.length > 3,
  };

  for (const { articles } of candidates.slice(0, 3)) {
    const summary = overview(articles);
    const article = matched.length
      ? [...articles].sort(
          (left, right) =>
            score(right.title) - score(left.title) ||
            Number(right === summary) - Number(left === summary),
        )[0]
      : summary;
    if (!article) continue;
    result.modules.push({
      module: article.module,
      title: article.title,
      purpose: article.purpose,
      facts: [...article.facts],
      ...(matched.length && article.fields.length
        ? {
            fields: [...article.fields]
              .sort((left, right) => score(right.name) - score(left.name))
              .slice(0, 4)
              .map(({ name, purpose, constraints }) => ({
                name,
                purpose,
                constraints,
              })),
          }
        : {}),
    });
  }

  while (
    JSON.stringify(result).length > WORKSPACE_PRODUCT_KNOWLEDGE_MAX_CHARS
  ) {
    result.truncated = true;
    const withFields = [...result.modules]
      .reverse()
      .find((module) => module.fields?.length);
    if (withFields?.fields) {
      withFields.fields.pop();
      if (!withFields.fields.length) delete withFields.fields;
      continue;
    }
    const withExtraFacts = [...result.modules]
      .reverse()
      .find((module) => module.facts.length > 1);
    if (withExtraFacts) {
      withExtraFacts.facts.pop();
      continue;
    }
    result.modules.pop();
  }

  return result;
}
