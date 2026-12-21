/**
 * SM-228 (G10): en annan publicering av samma version pågår redan.
 *
 * Kastas av `createDeploymentRecord` (`src/lib/deployment.ts`) innan någon rad
 * skapas, alltså före debiteringen och före Vercel-anropet. Ligger i en egen
 * modul utan databasberoende så att publiceringsrutten och dess tester kan
 * känna igen felet också när `@/lib/deployment` är mockad.
 */
export class DeploymentInProgressError extends Error {
  readonly deploymentId: string;

  constructor(deploymentId: string) {
    super("A publish of this version is already in progress");
    this.name = "DeploymentInProgressError";
    this.deploymentId = deploymentId;
  }
}
