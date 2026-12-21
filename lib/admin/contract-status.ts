import { stellarNetwork, type StellarNetwork } from "@/lib/wallet/network";
import { getPolicyContractId } from "@/lib/wallet/policy-contract";

/**
 * Which network this deployment runs on and which policy contract it talks
 * to, for the /admin overview.
 *
 * The contract ID comes from the same resolver the send path uses
 * (`getPolicyContractId`: env override first, then the committed
 * `.deployments/*.json` manifest), so the dashboard shows the contract the
 * app actually calls rather than re-reading the manifest on its own.
 *
 * Nothing here is substituted: an empty contract ID is reported as
 * `pending_deploy` with no link.
 */

export type ContractName = "tella-policy";

export interface ContractCard {
  name: ContractName;
  role: string;
  status: "deployed" | "pending_deploy";
  contractId: string | null;
  explorerUrl: string | null;
}

export interface NetworkStatus {
  network: StellarNetwork;
  /** Badge copy: the testnet deployment is the MVP, mainnet is production. */
  label: "Mainnet" | "Testnet MVP";
  contracts: ContractCard[];
}

export function explorerContractUrl(network: StellarNetwork, contractId: string): string {
  const segment = network === "PUBLIC" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${segment}/contract/${contractId}`;
}

/** The cards without any I/O — split out so the shape is testable. */
export function buildContractCards({
  network,
  policyContractId,
}: {
  network: StellarNetwork;
  policyContractId: string | null;
}): NetworkStatus {
  const id = policyContractId?.trim() || null;
  return {
    network,
    label: network === "PUBLIC" ? "Mainnet" : "Testnet MVP",
    contracts: [
      {
        name: "tella-policy",
        role: "Spend caps, 24h timelock escrow, panic freeze",
        status: id ? "deployed" : "pending_deploy",
        contractId: id,
        explorerUrl: id ? explorerContractUrl(network, id) : null,
      },
    ],
  };
}

export function loadContractStatus(): NetworkStatus {
  return buildContractCards({
    network: stellarNetwork(),
    policyContractId: getPolicyContractId(),
  });
}
