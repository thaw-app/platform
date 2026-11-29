import github from "@pulumi/github";
import { mergeOptions, type ResourceOptions } from "@pulumi/pulumi";
import type { PagesConfig } from "@/types";

// GitHub refuses a Pages source branch that does not exist, so a non-default
// one is created first, and kept on removal: it holds what the site published.
export function createPages(
	resourcePrefix: string,
	repo: github.Repository,
	defaultBranch: string,
	pages: PagesConfig,
	opts?: ResourceOptions,
): void {
	const { branch, path } = pages;
	const source =
		branch === defaultBranch
			? repo
			: new github.Branch(
					`${resourcePrefix}-pages-branch`,
					{ repository: repo.name, branch, sourceBranch: defaultBranch },
					mergeOptions(opts, { dependsOn: [repo], retainOnDelete: true }),
				);

	// GitHub serves a new gh-pages branch from / by itself, and answers 409 to
	// a second request to turn Pages on.
	if (source !== repo && branch === "gh-pages" && path === "/") return;

	new github.RepositoryPages(
		`${resourcePrefix}-pages`,
		{ repository: repo.name, buildType: "legacy", source: { branch, path } },
		mergeOptions(opts, { dependsOn: [source] }),
	);
}
