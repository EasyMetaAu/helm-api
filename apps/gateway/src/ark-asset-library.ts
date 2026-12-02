import { consumeResponseTextWithinBudget } from "@helm/core";
import { ArkAssetIdSchema, ArkMediaUrlSchema } from "@helm/shared";
import { z } from "zod";

const GroupId = z
  .string()
  .max(128)
  .regex(/^group-[A-Za-z0-9-]+$/);
export const GroupInput = z.strictObject({
  name: z.string().trim().min(1).max(255),
  description: z.string().max(300).optional(),
});
const wireTypes = { image: "Image", video: "Video", audio: "Audio" } as const;
export const AssetInput = z.strictObject({
  groupId: GroupId,
  url: ArkMediaUrlSchema,
  name: z.string().trim().min(1).max(64).optional(),
  mediaType: z.enum(["image", "video", "audio"]),
});
const ErrorCode = z
  .string()
  .max(128)
  .regex(/^[a-zA-Z][a-zA-Z0-9._-]*$/);
const Envelope = z.object({
  ResponseMetadata: z
    .object({ Error: z.object({ Code: z.string().optional() }).optional() })
    .optional(),
  Result: z.unknown().optional(),
});
const AssetResult = z.object({
  Id: ArkAssetIdSchema,
  GroupId,
  ProjectName: z.string(),
  AssetType: z.enum(["Image", "Video", "Audio"]),
  Status: z.enum(["Processing", "Active", "Failed"]),
  Error: z.object({ Code: z.string().optional() }).nullish(),
});
type Action = "CreateAssetGroup" | "CreateAsset" | "GetAssetGroup" | "GetAsset";

export class ArkLibraryError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 429 | 502 | 503,
    readonly code: string,
    message: string,
    readonly upstreamCode?: string,
  ) {
    super(message);
  }
}

export class ArkAssetLibrary {
  static fromEnv(env: NodeJS.ProcessEnv): ArkAssetLibrary | undefined {
    const ak = env.ARK_ASSET_ACCESS_KEY_ID?.trim();
    const sk = env.ARK_ASSET_SECRET_ACCESS_KEY?.trim();
    const project = env.ARK_ASSET_PROJECT?.trim() || "default";
    if (!ak && !sk && !env.ARK_ASSET_PROJECT?.trim()) return undefined;
    if (!ak || !sk) throw new Error("Ark asset management requires both control-plane credentials");
    return new ArkAssetLibrary(ak, sk, project);
  }
  private constructor(
    private readonly ak: string,
    private readonly sk: string,
    private readonly project: string,
  ) {}

  private async call<T>(
    action: Action,
    fields: object,
    result: z.ZodType<T>,
    signal: AbortSignal,
  ): Promise<T> {
    const host = "ark.cn-beijing.volcengineapi.com";
    const params = { Action: action, Version: "2024-01-01" };
    const body = JSON.stringify({ ...fields, ProjectName: this.project });
    const headers: Record<string, string> = { Host: host, "Content-Type": "application/json" };
    const { Signer } = await import("@volcengine/openapi");
    new Signer(
      { region: "cn-beijing", method: "POST", pathname: "/", params, headers, body },
      "ark",
    ).addAuthorization({ accessKeyId: this.ak, secretKey: this.sk });
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    if (deadline.aborted)
      throw new ArkLibraryError(503, "request_cancelled", "Request ended before dispatch to Ark");
    const creating = action.startsWith("Create");
    try {
      const response = await fetch(`https://${host}/?${new URLSearchParams(params)}`, {
        method: "POST",
        headers,
        body,
        redirect: "error",
        signal: deadline,
      });
      return await consumeResponseTextWithinBudget(
        response,
        128 * 1024,
        (text) => {
          const data = Envelope.parse(JSON.parse(text));
          const fault = data.ResponseMetadata?.Error;
          if (fault || !response.ok) {
            if (response.status >= 500 || response.status === 408)
              throw new Error("Ark server error");
            const upstreamCode = ErrorCode.safeParse(fault?.Code).data;
            throw new ArkLibraryError(
              response.status === 429 ? 429 : response.status === 404 ? 404 : 502,
              "upstream_rejected",
              "Ark rejected the asset management request",
              upstreamCode,
            );
          }
          return result.parse(data.Result);
        },
        undefined,
        deadline,
      );
    } catch (error) {
      if (error instanceof ArkLibraryError) throw error;
      throw creating
        ? new ArkLibraryError(
            502,
            "outcome_unknown",
            "Check the Ark asset library before creating again",
          )
        : new ArkLibraryError(
            502,
            "upstream_unavailable",
            "Unable to verify the Ark asset response",
          );
    }
  }

  async createGroup(input: z.infer<typeof GroupInput>, signal: AbortSignal) {
    const group = await this.call(
      "CreateAssetGroup",
      { Name: input.name, Description: input.description, GroupType: "AIGC" },
      z.object({ Id: GroupId }),
      signal,
    );
    return { groupId: group.Id };
  }
  async upload(input: z.infer<typeof AssetInput>, signal: AbortSignal) {
    const group = await this.call(
      "GetAssetGroup",
      { Id: input.groupId },
      z.object({ Id: GroupId, ProjectName: z.string(), GroupType: z.string() }),
      signal,
    );
    if (
      group.Id !== input.groupId ||
      group.ProjectName !== this.project ||
      group.GroupType !== "AIGC"
    )
      throw new ArkLibraryError(
        403,
        "asset_group_denied",
        "Select a virtual asset group in the configured Ark project",
      );
    const asset = await this.call(
      "CreateAsset",
      {
        GroupId: input.groupId,
        URL: input.url,
        AssetType: wireTypes[input.mediaType],
        Name: input.name,
      },
      z.object({ Id: ArkAssetIdSchema }),
      signal,
    );
    return { assetId: asset.Id };
  }
  async status(id: string, signal: AbortSignal) {
    const asset = await this.call("GetAsset", { Id: id }, AssetResult, signal);
    if (asset.Id !== id || asset.ProjectName !== this.project)
      throw new ArkLibraryError(
        502,
        "upstream_mismatch",
        "Ark returned an unexpected asset or project",
      );
    const errorCode = asset.Status === "Failed" && ErrorCode.safeParse(asset.Error?.Code).data;
    return {
      assetId: id,
      groupId: asset.GroupId,
      mediaType: asset.AssetType.toLowerCase(),
      status: asset.Status,
      ...(asset.Status === "Active" ? { uri: `asset://${id}` } : {}),
      ...(errorCode ? { errorCode } : {}),
    };
  }
}
