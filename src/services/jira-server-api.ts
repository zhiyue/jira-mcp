// JiraServerApiService: Jira Server (Data Center) implementation
// This class overrides methods for Jira Server API v2 compatibility
// Key differences from Jira Cloud API v3:
// - Uses /rest/api/2/ instead of /rest/api/3/
// - Uses plain text (with Wiki markup) instead of ADF for description/comments
// - PAT (Bearer Auth) only available in Data Center 8.14.0+
import {
  AddCommentResponse,
  CleanComment,
  CleanJiraIssue,
} from "../types/jira.js";
import { JiraApiService } from "./jira-api.js";

export class JiraServerApiService extends JiraApiService {
  constructor(
    baseUrl: string,
    email: string,
    apiToken: string,
    authType: "basic" | "bearer" = "basic"
  ) {
    // For Jira Server/Data Center:
    // - Basic Auth: username/password (works on all versions)
    // - Bearer Auth: Personal Access Tokens (PATs) available in Data Center 8.14.0+
    super(baseUrl, email, apiToken, authType);
  }

  // Override API path to use v2 instead of v3
  protected overrideApiPath(path: string): string {
    return path.replace("/rest/api/3/", "/rest/api/2/");
  }

  // Override fetchJson to use the correct API path
  protected async fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
    const serverUrl = this.overrideApiPath(url);
    return super.fetchJson<T>(serverUrl, init);
  }

  /**
   * Override: Handle plain text description from Jira Server API v2
   * Jira Server returns description as plain text string, not ADF object
   */
  protected cleanIssue(issue: any): CleanJiraIssue {
    // Handle description: Server returns plain text, Cloud returns ADF
    let description = "";
    if (typeof issue.fields?.description === "string") {
      // Jira Server: plain text
      description = issue.fields.description;
    } else if (issue.fields?.description?.content) {
      // Fallback for ADF format (shouldn't happen on Server, but safe)
      description = this.extractTextContent(issue.fields.description.content);
    }

    const cleanedIssue: CleanJiraIssue = {
      id: issue.id,
      key: issue.key,
      summary: issue.fields?.summary,
      status: issue.fields?.status?.name,
      created: issue.fields?.created,
      updated: issue.fields?.updated,
      description,
      relatedIssues: [],
    };

    // Extract issue mentions from plain text description
    if (description) {
      const mentions = this.extractIssueMentionsFromText(
        description,
        "description"
      );
      if (mentions.length > 0) {
        cleanedIssue.relatedIssues = mentions;
      }
    }

    // Handle issue links
    if (issue.fields?.issuelinks?.length > 0) {
      const links = issue.fields.issuelinks.map((link: any) => {
        const linkedIssue = link.inwardIssue || link.outwardIssue;
        const relationship = link.type.inward || link.type.outward;
        return {
          key: linkedIssue.key,
          summary: linkedIssue.fields?.summary,
          type: "link" as const,
          relationship,
          source: "description" as const,
        };
      });

      cleanedIssue.relatedIssues = [
        ...(cleanedIssue.relatedIssues || []),
        ...links,
      ];
    }

    // Handle parent issue
    if (issue.fields?.parent) {
      cleanedIssue.parent = {
        id: issue.fields.parent.id,
        key: issue.fields.parent.key,
        summary: issue.fields.parent.fields?.summary,
      };
    }

    // Handle epic link (customfield_10014 is common but may vary)
    if (issue.fields?.customfield_10014) {
      cleanedIssue.epicLink = {
        id: issue.fields.customfield_10014,
        key: issue.fields.customfield_10014,
        summary: undefined,
      };
    }

    // Handle subtasks
    if (issue.fields?.subtasks?.length > 0) {
      cleanedIssue.children = issue.fields.subtasks.map((subtask: any) => ({
        id: subtask.id,
        key: subtask.key,
        summary: subtask.fields?.summary,
      }));
    }

    return cleanedIssue;
  }

  /**
   * Override: Handle plain text comment body from Jira Server API v2
   */
  protected cleanComment(comment: {
    id: string;
    body?: any;
    author?: {
      displayName?: string;
    };
    created: string;
    updated: string;
  }): CleanComment {
    // Handle body: Server returns plain text, Cloud returns ADF
    let body = "";
    if (typeof comment.body === "string") {
      // Jira Server: plain text
      body = comment.body;
    } else if (comment.body?.content) {
      // Fallback for ADF format
      body = this.extractTextContent(comment.body.content);
    }

    const mentions = this.extractIssueMentionsFromText(
      body,
      "comment",
      comment.id
    );

    return {
      id: comment.id,
      body,
      author: comment.author?.displayName,
      created: comment.created,
      updated: comment.updated,
      mentions,
    };
  }

  /**
   * Extract issue mentions from plain text (for Jira Server)
   */
  private extractIssueMentionsFromText(
    text: string,
    source: "description" | "comment",
    commentId?: string
  ): CleanJiraIssue["relatedIssues"] {
    const mentions: NonNullable<CleanJiraIssue["relatedIssues"]> = [];
    const matches = text.match(/[A-Z]+-\d+/g) || [];

    matches.forEach((key: string) => {
      mentions.push({
        key,
        type: "mention",
        source,
        commentId,
      });
    });

    // Deduplicate by key
    return [...new Map(mentions.map((m) => [m.key, m])).values()];
  }

  /**
   * Override: Create issue with plain text description for Jira Server API v2
   */
  async createIssue(
    projectKey: string,
    issueType: string,
    summary: string,
    description?: string,
    fields?: Record<string, any>
  ): Promise<{ id: string; key: string }> {
    const payload = {
      fields: {
        project: {
          key: projectKey,
        },
        summary,
        issuetype: {
          name: issueType,
        },
        // Jira Server API v2: description is plain text (with optional Wiki markup)
        ...(description && { description }),
        ...fields,
      },
    };

    return this.fetchJson<{ id: string; key: string }>("/rest/api/3/issue", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Override: Transition issue with plain text comment for Jira Server API v2
   */
  async transitionIssue(
    issueKey: string,
    transitionId: string,
    comment?: string
  ): Promise<void> {
    const payload: any = {
      transition: { id: transitionId },
    };

    if (comment) {
      // Jira Server API v2: comment body is plain text
      payload.update = {
        comment: [
          {
            add: {
              body: comment, // Plain text, not ADF
            },
          },
        ],
      };
    }

    await this.fetchJson(`/rest/api/3/issue/${issueKey}/transitions`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Override: Add comment with plain text body for Jira Server API v2
   */
  async addCommentToIssue(
    issueIdOrKey: string,
    body: string
  ): Promise<AddCommentResponse> {
    // Jira Server API v2: body is plain text (with optional Wiki markup)
    const payload = {
      body, // Plain text, not ADF
    };

    const response = await this.fetchJson<any>(
      `/rest/api/3/issue/${issueIdOrKey}/comment`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    );

    return {
      id: response.id,
      author: response.author?.displayName,
      created: response.created,
      updated: response.updated,
      body: typeof response.body === "string" ? response.body : body,
    };
  }

  /**
   * Override: Add attachment using API v2 path for Jira Server
   */
  async addAttachment(
    issueKey: string,
    file: Buffer,
    filename: string
  ): Promise<{ id: string; filename: string }> {
    const formData = new FormData();
    formData.append("file", new Blob([file]), filename);

    const headers = new Headers(this.headers);
    headers.delete("Content-Type");
    headers.set("X-Atlassian-Token", "no-check");

    // Use API v2 path for Jira Server
    const response = await fetch(
      `${this.baseUrl}/rest/api/2/issue/${issueKey}/attachments`,
      {
        method: "POST",
        headers,
        body: formData,
      }
    );

    if (!response.ok) {
      await this.handleFetchError(response);
    }

    const data = await response.json();

    const attachment = data[0];
    return {
      id: attachment.id,
      filename: attachment.filename,
    };
  }
}
