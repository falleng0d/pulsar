/**
 * The phone's PR review pages: the PR (`#/pr/<agent>`) with tabs Summary /
 * Files / Checks, and one file (`#/pr/<agent>?f=<path>`), pushed on top,
 * with its threads and a comment button on each line. "Review" in the top
 * bar opens the review form in a sheet.
 */
import { Button, Segmented, SegmentedButton } from "konsta/react";
import { useState } from "react";
import type { AgentRow, GitPrReview } from "../../api/types.ts";
import { Counts, FileList, StatusMark } from "../../changes/FileList.tsx";
import { splitPath } from "../../changes/model.ts";
import type { PageProps } from "../../lib/registry.tsx";
import { navigate } from "../../lib/router.ts";
import { observer } from "../../lib/signals.ts";
import { findAgent } from "../../lib/store.ts";
import { PageShell } from "../../mobile/ui/PageShell.tsx";
import { SheetShell } from "../../mobile/ui/SheetShell.tsx";
import { checksSummary } from "../git/PrCard.tsx";
import { asChanged, openThreads, useReview } from "./data.ts";
import {
	type ReviewTarget,
	useReviewNote,
	useReviewProgress,
} from "./progress.ts";
import {
	Checks,
	EMPTY_REVIEW_DRAFT,
	FileReview,
	noPrText,
	PrHead,
	type ReviewDraft,
	ReviewForm,
	Summary,
	ThreadsTruncated,
} from "./Review.tsx";
import { ReviewNavigation, UnanchoredDrafts } from "./ReviewNavigation.tsx";
import "../../changes/changes.css";
import "../git/git.css";
import "./prreview.css";

/** Konsta's strong segmented control on Pulsar's tokens (AA in both themes). */
const SEG = {
	strongBgIos: "bg-[var(--ds-surface-3)]",
	strongBgMaterial: "bg-[var(--ds-surface-3)]",
	strongHighlightBgIos: "bg-[var(--p-seg-on)]",
	strongHighlightBgMaterial: "bg-[var(--p-seg-on)]",
};

type Tab = "summary" | "files" | "checks";
const TABS: Tab[] = ["summary", "files", "checks"];
const TAB_LABEL: Record<Tab, string> = {
	summary: "Summary",
	files: "Files",
	checks: "Checks",
};

function openFile(id: string, target: ReviewTarget, replace = false) {
	navigate(
		{
			view: "page",
			name: "pr",
			arg: id,
			params: {
				f: target.path,
				...(target.thread ? { thread: target.thread } : {}),
			},
		},
		{ replace },
	);
}

function ReviewSheet({
	agent,
	r,
	open,
	onClose,
}: {
	agent: AgentRow;
	r: GitPrReview;
	open: boolean;
	onClose: () => void;
}) {
	const [draft, setDraft] = useReviewNote<ReviewDraft>(
		r,
		["verdict"],
		EMPTY_REVIEW_DRAFT,
	);
	return (
		<SheetShell
			open={open}
			onClose={onClose}
			title="Submit review"
			detents={[0, 1]}
			initial={1}
			className="g-modal"
			testId="review-sheet"
		>
			<div className="p-sheet-pad">
				{open && (
					<ReviewForm
						agentId={agent.id}
						r={r}
						mobile
						draft={draft}
						onDraft={setDraft}
						onDone={onClose}
					/>
				)}
			</div>
		</SheetShell>
	);
}

function Overview({
	agent,
	r,
	tab,
	setTab,
	onReview,
}: {
	agent: AgentRow;
	r: GitPrReview;
	tab: Tab;
	setTab: (t: Tab) => void;
	onReview: () => void;
}) {
	const progress = useReviewProgress(r);
	const open = openThreads(r.threads);
	const sum = checksSummary(r.checks);
	return (
		<div className="prv-phone">
			<PrHead r={r} />
			<UnanchoredDrafts r={r} />
			{/* In the page, not the top bar (it has no room for more buttons). */}
			<Button large rounded onClick={onReview}>
				Submit review
			</Button>
			{/* Same look as Usage's segmented controls (ui.css .p-seg). */}
			<Segmented
				strong
				rounded
				colors={SEG}
				className="p-seg prv-seg"
				role="tablist"
				aria-label="Review"
			>
				{TABS.map((t) => (
					<SegmentedButton
						key={t}
						active={tab === t}
						role="tab"
						aria-selected={tab === t}
						onClick={() => setTab(t)}
					>
						{TAB_LABEL[t]}
					</SegmentedButton>
				))}
			</Segmented>
			<div role="tabpanel" aria-label={TAB_LABEL[tab]} className="prv-panel">
				{tab === "summary" && <Summary r={r} onFiles={() => setTab("files")} />}
				{tab === "files" &&
					(r.files.length === 0 ? (
						<p className="prv-empty">{r.message ?? "No files changed."}</p>
					) : (
						<>
							<ThreadsTruncated r={r} />
							{(open > 0 || r.threadsTruncated) && (
								<p className="prv-note">
									{open}
									{r.threadsTruncated ? "+" : ""} open{" "}
									{open === 1 && !r.threadsTruncated ? "thread" : "threads"}
								</p>
							)}
							<ReviewNavigation
								r={r}
								current={null}
								go={(target) => openFile(agent.id, target)}
							/>
							<FileList
								files={r.files.map(asChanged)}
								label="Changed files"
								reviewed={(f) => progress.has(f.path)}
								onSelect={(f) => openFile(agent.id, { path: f.path })}
							/>
						</>
					))}
				{tab === "checks" && (
					<>
						<p className={`g-sum ${sum.tone} prv-note`}>{sum.text}</p>
						<Checks checks={r.checks} />
					</>
				)}
			</div>
		</div>
	);
}

function FilePage({
	agent,
	r,
	path,
	thread,
}: {
	agent: AgentRow;
	r: GitPrReview;
	path: string;
	thread?: string;
}) {
	const f = r.files.find((x) => x.path === path);
	if (!f)
		return (
			<p className="prv-empty" role="status">
				This file is not in the PR any more.
			</p>
		);
	return (
		<div className="prv-phone prv-phone-file">
			<h2 className="cv-section-head">
				<StatusMark file={asChanged(f)} />
				<span className="cv-name">
					{f.oldPath ? (
						<span className="cv-dir">from {f.oldPath}</span>
					) : (
						<span className="cv-dir">
							{splitPath(path).dir.replace(/\/$/, "")}
						</span>
					)}
				</span>
				<Counts file={asChanged(f)} />
			</h2>
			<ReviewNavigation
				r={r}
				current={{ path, thread }}
				go={(target) => openFile(agent.id, target, true)}
			/>
			<FileReview
				key={`${r.pr?.url}:${path}`}
				agent={agent}
				r={r}
				file={f}
				layout="unified"
				mobile
				thread={thread}
			/>
		</div>
	);
}

function ReviewPhoneImpl({ arg, params }: PageProps) {
	const agent = findAgent(arg);
	const q = useReview(arg);
	const r = q.data;
	const file = params.f;
	const [tab, setTab] = useState<Tab>(
		TABS.includes(params.t as Tab) ? (params.t as Tab) : "summary",
	);
	const [sheet, setSheet] = useState(false);
	const route = {
		view: "page" as const,
		name: "pr",
		arg,
		params,
	};
	const ready = !!agent && !!r?.pr;
	return (
		<>
			<PageShell
				title={
					file
						? splitPath(file).name
						: r?.pr
							? `PR #${r.pr.number}`
							: "Pull request"
				}
				subtitle={agent?.name}
				route={route}
				large={false}
				className="p-kit"
				testId="pr-page"
			>
				{!ready ? (
					<p className="prv-empty" role="status">
						{agent ? noPrText(r, q.error) : "This agent is gone."}
					</p>
				) : file ? (
					<FilePage agent={agent!} r={r!} path={file} thread={params.thread} />
				) : (
					<Overview
						agent={agent!}
						r={r!}
						tab={tab}
						setTab={setTab}
						onReview={() => setSheet(true)}
					/>
				)}
			</PageShell>
			{ready && !file && (
				<ReviewSheet
					key={`${agent!.id}:${r!.pr!.url}`}
					agent={agent!}
					r={r!}
					open={sheet}
					onClose={() => setSheet(false)}
				/>
			)}
		</>
	);
}

export default observer(ReviewPhoneImpl);
