import github from "@pulumi/github";
import {
	ComponentResource,
	type ComponentResourceOptions,
	mergeOptions,
	type Resource,
} from "@pulumi/pulumi";
import type { ResolvedRepoConfig, TeamAccess, TeamResourceMap } from "@/types";
import { createBranchProtection } from "./branch";
import { createEnvironments } from "./environments";
import { createCodeowners, createDependabot } from "./files";
import { createLabels } from "./labels";
import { createPages } from "./pages";
import { createRepositoryRulesets } from "./rulesets";

type ActiveRepoContext = {
	resourcePrefix: string;
	repo: github.Repository;
	teams: TeamAccess[];
	resolvedRepoRulesets: ResolvedRepoConfig["resolvedRepoRulesets"];
	resolvedBranchProtection: ResolvedRepoConfig["resolvedBranchProtection"];
	environments: ResolvedRepoConfig["environments"];
	labels: ResolvedRepoConfig["labels"];
	security: ResolvedRepoConfig["security"];
	defaultBranch: string;
	codeownersContent: string;
	dependabotContent: string;
	dependabotByPullRequest: boolean;
	pages: ResolvedRepoConfig["pages"];
	teamResources: TeamResourceMap;
	// Org-wide settings this repo's own settings can only narrow.
	orgSettings: Resource[];
};

const status = (on: boolean) => (on ? "enabled" : "disabled");

function provisionTeamAccess(
	parent: OrgRepository,
	ctx: ActiveRepoContext,
): void {
	if (ctx.teams.length === 0) return;

	const teamsComponent = new ComponentResource(
		"custom:github:OrgRepositoryTeams",
		`${ctx.resourcePrefix}-teams`,
		{},
		{ parent },
	);
	for (const { slug, teamId, permission } of ctx.teams) {
		new github.TeamRepository(
			`${ctx.resourcePrefix}-team-${slug}`,
			{ repository: ctx.repo.name, teamId, permission },
			{
				parent: teamsComponent,
				dependsOn: [ctx.repo],
				aliases: [{ parent }],
			},
		);
	}
}

function provisionRepositoryRulesets(
	parent: OrgRepository,
	ctx: ActiveRepoContext,
): void {
	if (ctx.resolvedRepoRulesets.length === 0) return;

	const rulesetsComponent = new ComponentResource(
		"custom:github:OrgRepositoryRulesets",
		`${ctx.resourcePrefix}-rulesets`,
		{},
		{ parent },
	);
	createRepositoryRulesets(
		ctx.resourcePrefix,
		ctx.repo,
		ctx.resolvedRepoRulesets,
		{
			parent: rulesetsComponent,
			aliases: [{ parent }],
		},
	);
}

function provisionBranchProtection(
	parent: OrgRepository,
	ctx: ActiveRepoContext,
): void {
	const bpEntries = Object.entries(ctx.resolvedBranchProtection);
	if (bpEntries.length === 0) return;

	const bpComponent = new ComponentResource(
		"custom:github:OrgRepositoryBranchProtection",
		`${ctx.resourcePrefix}-branch-protection`,
		{},
		{ parent },
	);
	for (const [pattern, protection] of bpEntries) {
		createBranchProtection(
			{
				resourceName: `${ctx.resourcePrefix}-bp-${pattern.replace(/[/*?[\]]/g, "-")}`,
				pattern,
				protection,
				repo: ctx.repo,
			},
			mergeOptions({ parent: bpComponent }, { aliases: [{ parent }] }),
		);
	}
}

// Waits for the org setting, which would otherwise reject the change.
function provisionWorkflowPermissions(
	parent: OrgRepository,
	ctx: ActiveRepoContext,
) {
	new github.WorkflowRepositoryPermissions(
		`${ctx.resourcePrefix}-workflow-permissions`,
		{
			repository: ctx.repo.name,
			defaultWorkflowPermissions: "read",
			canApprovePullRequestReviews: ctx.security.actionsCanOpenPullRequests,
		},
		{ parent, dependsOn: [ctx.repo, ...ctx.orgSettings] },
	);
}

// Security updates need alerts, so the alerts setting is applied first.
function provisionDependabot(parent: OrgRepository, ctx: ActiveRepoContext) {
	const alerts = new github.RepositoryVulnerabilityAlerts(
		`${ctx.resourcePrefix}-dependabot-alerts`,
		{ repository: ctx.repo.name, enabled: ctx.security.dependabotAlerts },
		{ parent, dependsOn: [ctx.repo] },
	);
	new github.RepositoryDependabotSecurityUpdates(
		`${ctx.resourcePrefix}-dependabot-security-updates`,
		{
			repository: ctx.repo.name,
			enabled: ctx.security.dependabotSecurityUpdates,
		},
		{ parent, dependsOn: [alerts] },
	);
}

function provisionActiveRepoResources(
	parent: OrgRepository,
	ctx: ActiveRepoContext,
): void {
	provisionTeamAccess(parent, ctx);
	provisionRepositoryRulesets(parent, ctx);
	provisionBranchProtection(parent, ctx);

	provisionDependabot(parent, ctx);
	provisionWorkflowPermissions(parent, ctx);

	createEnvironments(
		{
			resourcePrefix: ctx.resourcePrefix,
			environments: ctx.environments ?? [],
			repo: ctx.repo,
			teamResources: ctx.teamResources,
		},
		{ parent },
	);

	if (ctx.labels && Object.keys(ctx.labels).length > 0) {
		createLabels(
			{
				resourcePrefix: ctx.resourcePrefix,
				labels: ctx.labels,
				repo: ctx.repo,
			},
			{ parent },
		);
	}

	createCodeowners(
		ctx.resourcePrefix,
		ctx.repo,
		ctx.defaultBranch,
		ctx.codeownersContent,
		{
			parent,
			dependsOn: [ctx.repo],
		},
	);

	createDependabot(
		ctx.resourcePrefix,
		ctx.repo,
		ctx.defaultBranch,
		ctx.dependabotContent,
		ctx.dependabotByPullRequest,
		{
			parent,
			dependsOn: [ctx.repo],
		},
	);

	if (ctx.pages) {
		createPages(ctx.resourcePrefix, ctx.repo, ctx.defaultBranch, ctx.pages, {
			parent,
		});
	}
}

export default class OrgRepository extends ComponentResource {
	constructor(
		resourcePrefix: string,
		config: ResolvedRepoConfig,
		teamResources: TeamResourceMap,
		opts?: ComponentResourceOptions,
		orgSettings: Resource[] = [],
	) {
		super("custom:github:OrgRepository", resourcePrefix, {}, opts);

		const {
			name: githubName,
			adopt,
			description,
			visibility,
			topics,
			homepage,
			mergeStrategies,
			deleteBranchOnMerge,
			hasIssues,
			hasWiki,
			hasProjects,
			hasDiscussions,
			security,
			autoInit,
			archived,
			teams,
			resolvedRepoRulesets,
			resolvedBranchProtection,
			environments,
			labels,
			squashMergeCommitTitle,
			squashMergeCommitMessage,
			defaultBranch,
			codeownersContent,
			dependabotContent,
			dependabotByPullRequest,
			pages,
		} = config;

		const allowSquashMerge = mergeStrategies.includes("squash");

		const repo = new github.Repository(
			resourcePrefix,
			{
				name: githubName,
				description,
				visibility,
				deleteBranchOnMerge,
				hasIssues,
				hasWiki,
				hasProjects,
				hasDiscussions,
				autoInit,
				archived,
				topics: topics ?? [],
				homepageUrl: homepage,
				allowMergeCommit: mergeStrategies.includes("merge"),
				allowRebaseMerge: mergeStrategies.includes("rebase"),
				allowSquashMerge,
				...(allowSquashMerge && {
					squashMergeCommitTitle,
					squashMergeCommitMessage,
				}),
				// GitHub Free offers secret scanning on public repos only.
				...(visibility === "public" && {
					securityAndAnalysis: {
						secretScanning: { status: status(security.secretScanning) },
						secretScanningPushProtection: {
							status: status(security.pushProtection),
						},
					},
				}),
			},
			{
				parent: this,
				...(adopt ? { import: githubName } : {}),
			},
		);

		if (!archived) {
			provisionActiveRepoResources(this, {
				resourcePrefix,
				repo,
				teams,
				resolvedRepoRulesets,
				resolvedBranchProtection,
				environments,
				labels,
				security,
				defaultBranch,
				codeownersContent,
				dependabotContent,
				dependabotByPullRequest,
				pages,
				teamResources,
				orgSettings,
			});
		}

		this.registerOutputs();
	}
}
