export type ContainerRuntime = "docker" | "openshell";
export type ContainerNetwork = "none" | "bridge" | "host";

export interface ContainerMount {
  source: string;
  target: string;
  readOnly?: boolean;
}

export interface ContainerPolicy {
  image: string;
  mount: ContainerMount;
  network: ContainerNetwork;
  user: string;
  timeoutMs: number;
}

export interface CommandRunnerOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface CommandResult {
  stdout: string;
  stderr?: string;
  exitCode?: number;
}

export interface CommandRunner {
  run(argv: readonly string[], options?: CommandRunnerOptions): Promise<CommandResult>;
}

export interface PreparedContainer {
  id: string;
  runtime: ContainerRuntime;
  policy: ContainerPolicy;
  command: readonly string[];
}

export interface ContainerAdapter {
  prepare(policy: ContainerPolicy): Promise<PreparedContainer>;
  exec(
    container: Pick<PreparedContainer, "id">,
    command: readonly string[],
    options?: CommandRunnerOptions,
  ): Promise<CommandResult>;
  cleanup(container: Pick<PreparedContainer, "id">): Promise<CommandResult>;
}

export class ContainerPolicyError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "ContainerPolicyError";
  }
}

/** Renders argv directly; it never invokes a shell or starts Docker itself. */
export function renderDockerCommand(
  policy: ContainerPolicy,
  command: readonly string[] = [],
): string[] {
  validatePolicy(policy);
  validateCommand(command, false);
  return [
    "docker",
    "run",
    "--rm",
    "--network",
    policy.network,
    "--user",
    policy.user,
    "--mount",
    renderMount(policy.mount),
    "--stop-timeout",
    String(Math.ceil(policy.timeoutMs / 1_000)),
    policy.image,
    ...command,
  ];
}

export function renderOpenShellCommand(
  policy: ContainerPolicy,
  command: readonly string[] = [],
): string[] {
  validatePolicy(policy);
  validateCommand(command, false);
  return [
    "openshell",
    "sandbox",
    "run",
    "--network",
    policy.network,
    "--user",
    policy.user,
    "--mount",
    renderMount(policy.mount),
    "--timeout-ms",
    String(policy.timeoutMs),
    policy.image,
    ...command,
  ];
}

interface ContainerAdapterOptions {
  runner?: CommandRunner;
}

/** A Docker contract adapter. Application guards here are not OS/container sandboxing. */
export class DockerContainerAdapter implements ContainerAdapter {
  private readonly runner: CommandRunner | undefined;
  private nextId = 1;

  public constructor(options: ContainerAdapterOptions = {}) {
    this.runner = options.runner;
  }

  public async prepare(policy: ContainerPolicy): Promise<PreparedContainer> {
    const command = renderDockerCommand(policy);
    const result = this.runner
      ? await this.runner.run(command, { timeoutMs: policy.timeoutMs })
      : undefined;
    const id = result?.stdout.trim() || `prepared-docker-${this.nextId++}`;
    return { id, runtime: "docker", policy: structuredClone(policy), command };
  }

  public async exec(
    container: Pick<PreparedContainer, "id">,
    command: readonly string[],
    options: CommandRunnerOptions = {},
  ): Promise<CommandResult> {
    validateContainerId(container.id);
    validateCommand(command, true);
    if (!this.runner) throw new ContainerPolicyError("No command runner was injected");
    return this.runner.run(["docker", "exec", container.id, ...command], options);
  }

  public async cleanup(
    container: Pick<PreparedContainer, "id">,
  ): Promise<CommandResult> {
    validateContainerId(container.id);
    if (!this.runner) return { stdout: "" };
    return this.runner.run(["docker", "rm", "-f", container.id]);
  }
}

/** OpenShell uses the same contract while keeping its runtime command explicit. */
export class OpenShellContainerAdapter implements ContainerAdapter {
  private readonly runner: CommandRunner | undefined;
  private nextId = 1;

  public constructor(options: ContainerAdapterOptions = {}) {
    this.runner = options.runner;
  }

  public async prepare(policy: ContainerPolicy): Promise<PreparedContainer> {
    const command = renderOpenShellCommand(policy);
    const result = this.runner
      ? await this.runner.run(command, { timeoutMs: policy.timeoutMs })
      : undefined;
    const id = result?.stdout.trim() || `prepared-openshell-${this.nextId++}`;
    return { id, runtime: "openshell", policy: structuredClone(policy), command };
  }

  public async exec(
    container: Pick<PreparedContainer, "id">,
    command: readonly string[],
    options: CommandRunnerOptions = {},
  ): Promise<CommandResult> {
    validateContainerId(container.id);
    validateCommand(command, true);
    if (!this.runner) throw new ContainerPolicyError("No command runner was injected");
    return this.runner.run(
      ["openshell", "sandbox", "exec", container.id, ...command],
      options,
    );
  }

  public async cleanup(
    container: Pick<PreparedContainer, "id">,
  ): Promise<CommandResult> {
    validateContainerId(container.id);
    if (!this.runner) return { stdout: "" };
    return this.runner.run(["openshell", "sandbox", "delete", container.id]);
  }
}

function validatePolicy(policy: ContainerPolicy): void {
  if (!policy || typeof policy !== "object")
    throw new ContainerPolicyError("Policy is required");
  if (!policy.image || hasUnsafeArgument(policy.image)) {
    throw new ContainerPolicyError(
      "Container image is required and must be one argv value",
    );
  }
  if (!policy.mount || !isAbsolutePath(policy.mount.source)) {
    throw new ContainerPolicyError("Container mount source must be absolute");
  }
  if (!isAbsolutePath(policy.mount.target)) {
    throw new ContainerPolicyError("Container mount target must be absolute");
  }
  if (
    policy.network !== "none" &&
    policy.network !== "bridge" &&
    policy.network !== "host"
  ) {
    throw new ContainerPolicyError(
      `Unsupported container network: ${String(policy.network)}`,
    );
  }
  if (!/^\d+(?::\d+)?$/u.test(policy.user)) {
    throw new ContainerPolicyError("Container user must be uid or uid:gid");
  }
  if (!Number.isInteger(policy.timeoutMs) || policy.timeoutMs < 1) {
    throw new ContainerPolicyError("Container timeoutMs must be a positive integer");
  }
}

function validateCommand(command: readonly string[], required: boolean): void {
  if (required && command.length === 0)
    throw new ContainerPolicyError("Container command is required");
  if (command.some((part) => !part || hasUnsafeArgument(part))) {
    throw new ContainerPolicyError(
      "Container command must contain non-empty argv values",
    );
  }
}

function validateContainerId(id: string): void {
  if (!id || hasUnsafeArgument(id))
    throw new ContainerPolicyError("Container id is invalid");
}

function renderMount(mount: ContainerMount): string {
  return `type=bind,source=${mount.source},target=${mount.target}${mount.readOnly ? ",readonly" : ""}`;
}

function isAbsolutePath(value: string): boolean {
  return (
    typeof value === "string" && value.startsWith("/") && !hasUnsafeArgument(value)
  );
}

function hasUnsafeArgument(value: string): boolean {
  return value.includes("\0") || value.includes("\n") || value.includes("\r");
}
