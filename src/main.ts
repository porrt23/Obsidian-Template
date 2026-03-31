// main.ts
import {
	App,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	WorkspaceLeaf,
	ItemView,
	MarkdownRenderer,
} from "obsidian";

const VIEW_TYPE_PLANE = "plane-projects-view";

type PlaneStatus = "Backlog" | "Todo" | "In Progress" | "Review" | "Done";

interface PlaneWorkItem {
	id: string;
	title: string;
	status: PlaneStatus;
	project?: string;
	assignee?: string;
	dueDate?: string;
	tags: string[];
	file: TFile;
	line: number;
}

interface PlanePluginSettings {
	projectTag: string;
	statusProperty: string;
	projectProperty: string;
	assigneeProperty: string;
	dueDateProperty: string;
}

const DEFAULT_SETTINGS: PlanePluginSettings = {
	projectTag: "#project",
	statusProperty: "status",
	projectProperty: "project",
	assigneeProperty: "assignee",
	dueDateProperty: "due",
};

export default class PlaneLikePlugin extends Plugin {
	settings: PlanePluginSettings;

	async onload() {
		await this.loadSettings();

		this.registerView(
			VIEW_TYPE_PLANE,
			(leaf: WorkspaceLeaf) => new PlaneProjectsView(leaf, this),
		);

		this.addCommand({
			id: "open-plane-projects-view",
			name: "Open Plane-like Projects View",
			callback: () => {
				this.activateView();
			},
		});

		this.addRibbonIcon("layout-kanban", "Plane Projects", () => {
			this.activateView();
		});

		this.addSettingTab(new PlaneSettingsTab(this.app, this));
	}

	onunload() {
		this.app.workspace
			.getLeavesOfType(VIEW_TYPE_PLANE)
			.forEach((leaf) => leaf.detach());
	}

	async activateView() {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(VIEW_TYPE_PLANE)[0];

		if (!leaf) {
			// getRightLeaf returns WorkspaceLeaf | null, so check it
			const newLeaf = workspace.getRightLeaf(false);
			if (!newLeaf) return; // bail out if Obsidian couldn't create one

			leaf = newLeaf;
			await leaf.setViewState({ type: VIEW_TYPE_PLANE, active: true });
		}

		workspace.revealLeaf(leaf);
	}


	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

class PlaneProjectsView extends ItemView {
	plugin: PlaneLikePlugin;
	items: PlaneWorkItem[] = [];
	containerEl: HTMLElement;

	constructor(leaf: WorkspaceLeaf, plugin: PlaneLikePlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_PLANE;
	}

	getDisplayText(): string {
		return "Plane Projects";
	}

	async onOpen() {
		this.containerEl = this.contentEl;
		this.containerEl.empty();
		this.containerEl.addClass("plane-projects-view");

		const header = this.containerEl.createDiv("plane-header");
		header.createEl("h2", { text: "Plane-like Projects" });

		const refreshBtn = header.createEl("button", { text: "Refresh" });
		refreshBtn.addEventListener("click", () => this.refresh());

		await this.refresh();
	}

	async refresh() {
		this.items = await this.scanVaultForItems();
		this.renderBoard();
	}

	async scanVaultForItems(): Promise<PlaneWorkItem[]> {
		const items: PlaneWorkItem[] = [];
		const files = this.app.vault.getMarkdownFiles();
		const { metadataCache, vault } = this.app;
		const settings = this.plugin.settings;

		for (const file of files) {
			const cache = metadataCache.getFileCache(file);
			if (!cache) continue;

			// Only include notes that look like "project work items" (contain project tag).
			const text = await vault.cachedRead(file);
			if (!text.contains(settings.projectTag)) continue;

			const lines = text.split("\n");
			lines.forEach((line, index) => {
				// Simple task pattern: "- [ ] Task title"
				const taskMatch = line.match(/^\s*-\s*\[(.| )\]\s+(.*)$/);
				if (!taskMatch || !taskMatch[2]) return;

				const title = taskMatch[2].trim();
				const properties = extractInlineProperties(title);

				const status =
					(properties[settings.statusProperty] as PlaneStatus) ?? "Backlog";

				const item: PlaneWorkItem = {
					id: `${file.path}:${index}`,
					title,
					status,
					project: properties[settings.projectProperty],
					assignee: properties[settings.assigneeProperty],
					dueDate: properties[settings.dueDateProperty],
					tags: extractTagsFromLine(line),
					file,
					line: index,
				};

				items.push(item);
			});
		}

		return items;
	}

	renderBoard() {
		this.containerEl.findAll(".plane-board").forEach((el) => el.remove());

		const board = this.containerEl.createDiv("plane-board");
		const statuses: PlaneStatus[] = [
			"Backlog",
			"Todo",
			"In Progress",
			"Review",
			"Done",
		];
		
		const grouped: Record<PlaneStatus, PlaneWorkItem[]> = {
			Backlog: [],
			Todo: [],
			"In Progress": [],
			Review: [],
			Done: [],
		} as any;

		for (const item of this.items) {
			if (!grouped[item.status]) grouped[item.status as PlaneStatus] = [];
			grouped[item.status as PlaneStatus].push(item);
		}

		// Fix type-safe initialization
		grouped["In Progress"] = grouped["In Progress"] ?? [];

		statuses.forEach((status) => {
			const column = board.createDiv("plane-column");
			const header = column.createDiv("plane-column-header");
			header.createEl("h3", { text: status });

			const list = column.createDiv("plane-column-list");
			list.dataset["status"] = status;

			grouped[status]?.forEach((item) => {
				const card = list.createDiv("plane-card");
				card.draggable = true;
				card.dataset["itemId"] = item.id;

				const titleEl = card.createDiv("plane-card-title");
				titleEl.textContent = stripInlineProps(item.title);

				const meta = card.createDiv("plane-card-meta");
				if (item.project) meta.createSpan({ text: `📁 ${item.project}` });
				if (item.assignee) meta.createSpan({ text: ` 👤 ${item.assignee}` });
				if (item.dueDate) meta.createSpan({ text: ` ⏰ ${item.dueDate}` });

				if (item.tags.length) {
					const tagsEl = card.createDiv("plane-card-tags");
					item.tags.forEach((t) => tagsEl.createSpan({ text: t }));
				}

				card.addEventListener("dblclick", () => {
					this.app.workspace.openLinkText(item.file.path, "", true);
				});

				// Drag & drop handlers
				card.addEventListener("dragstart", (ev) => {
					ev.dataTransfer?.setData("text/plain", item.id);
				});
			});

			// Column drop target
			list.addEventListener("dragover", (ev) => {
				ev.preventDefault();
			});
			list.addEventListener("drop", async (ev) => {
				ev.preventDefault();
				const itemId = ev.dataTransfer?.getData("text/plain");
				if (!itemId) return;
				await this.updateItemStatus(itemId, status);
				await this.refresh();
			});
		});
	}

	async updateItemStatus(itemId: string, newStatus: PlaneStatus) {
		const item = this.items.find((i) => i.id === itemId);
		if (!item) return;

		const { file, line } = item;
		const text = await this.app.vault.read(file);
		const lines = text.split("\n");
		const targetLine = lines[line];

		if (!targetLine) return;

		const settings = this.plugin.settings;
		const updatedLine = upsertInlineProperty(
			targetLine,
			settings.statusProperty,
			newStatus,
		);

		lines[line] = updatedLine;
		await this.app.vault.modify(file, lines.join("\n"));
	}
}

/**
 * Extracts properties encoded inline like:
 * "Implement auth status:In Progress project:Plane assignee:alex due:2026-02-20"
 */
function extractInlineProperties(text: string): Record<string, string> {
	const props: Record<string, string> = {};
	const regex = /(\w+):([^\s#]+)/g;
	let match: RegExpExecArray | null;

	while ((match = regex.exec(text)) !== null) {
		const [, key, value] = match;
		if (key && value) {
			props[key] = value;
		}
	}
	return props;
}

function upsertInlineProperty(
	line: string,
	key: string,
	value: string,
): string {
	const regex = new RegExp(`(\\b${key}:)([^\\s#]+)`);
	if (regex.test(line)) {
		return line.replace(regex, `$1${value}`);
	} else {
		// Insert before trailing tags if present, else at end.
		const tagIndex = line.search(/#[^\s]+$/);
		if (tagIndex !== -1) {
			return (
				line.slice(0, tagIndex).trimEnd() +
				` ${key}:${value} ` +
				line.slice(tagIndex)
			);
		}
		return line.trimEnd() + ` ${key}:${value}`;
	}
}

function stripInlineProps(text: string): string {
	return text.replace(/(\w+):([^\s#]+)/g, "").replace(/\s+/g, " ").trim();
}

function extractTagsFromLine(line: string): string[] {
	const regex = /#([\p{Letter}\p{Number}\-_\/]+)/gu;
	const tags: string[] = [];
	let match: RegExpExecArray | null;
	while ((match = regex.exec(line)) !== null) {
		tags.push("#" + match[1]);
	}
	return tags;
}

class PlaneSettingsTab extends PluginSettingTab {
	plugin: PlaneLikePlugin;

	constructor(app: App, plugin: PlaneLikePlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("h2", { text: "Plane-like Projects Settings" });

		new Setting(containerEl)
			.setName("Project tag")
			.setDesc("Only tasks in notes containing this tag are treated as work items.")
			.addText((text) =>
				text
					.setPlaceholder("#project")
					.setValue(this.plugin.settings.projectTag)
					.onChange(async (value) => {
						this.plugin.settings.projectTag = value.trim() || "#project";
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Status property")
			.setDesc("Inline property key for status, e.g. status:Todo.")
			.addText((text) =>
				text
					.setPlaceholder("status")
					.setValue(this.plugin.settings.statusProperty)
					.onChange(async (value) => {
						this.plugin.settings.statusProperty = value.trim() || "status";
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Project property")
			.setDesc("Inline property key for project name.")
			.addText((text) =>
				text
					.setPlaceholder("project")
					.setValue(this.plugin.settings.projectProperty)
					.onChange(async (value) => {
						this.plugin.settings.projectProperty = value.trim() || "project";
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Assignee property")
			.setDesc("Inline property key for assignee.")
			.addText((text) =>
				text
					.setPlaceholder("assignee")
					.setValue(this.plugin.settings.assigneeProperty)
					.onChange(async (value) => {
						this.plugin.settings.assigneeProperty =
							value.trim() || "assignee";
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Due date property")
			.setDesc("Inline property key for due date (YYYY-MM-DD).")
			.addText((text) =>
				text
					.setPlaceholder("due")
					.setValue(this.plugin.settings.dueDateProperty)
					.onChange(async (value) => {
						this.plugin.settings.dueDateProperty = value.trim() || "due";
						await this.plugin.saveSettings();
					}),
			);
	}
}
