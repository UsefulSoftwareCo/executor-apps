import { array, boolean, json, mutation, number, object, query, record, router, string, type JsonValue } from "apps";
import { always } from "apps/operations/approval";
import { ociRequest, type OciCredentials, type OciRequest } from "./signing.js";

// Hand-written tools for the OCI Core Services (iaas.<region>.oraclecloud.com) and IAM
// (identity.<region>.oci.oraclecloud.com) REST APIs, API version 20160918, signed with the account's API key.
// Oracle publishes no OpenAPI document for these APIs, so the operations people use most are written out here.

type Fetch = typeof fetch;

const id = (what: string) => string({ description: `OCID of the ${what}.`, minLength: 1 });
const compartmentId = string({
  description: "Compartment OCID. Defaults to the tenancy (root compartment). Find OCIDs with compartments.list.",
}).optional();
const page = {
  limit: number({ description: "Page size, 1 to 1000." }).optional(),
  page: string({ description: "The nextPage value from the previous call." }).optional(),
};
const freeformTags = record(string()).optional();
const definedTags = record(record(json())).optional();
const ifMatch = string({ description: "ETag from a get; the update fails if the resource changed since." }).optional();

const List = object({ items: array(json()), nextPage: string().optional() });
const One = object({ data: json(), etag: string().optional() });

const instanceActions = [
  "START",
  "STOP",
  "RESET",
  "SOFTSTOP",
  "SOFTRESET",
  "SENDDIAGNOSTICINTERRUPT",
  "DIAGNOSTICREBOOT",
  "REBOOTMIGRATE",
] as const;

const compact = <T extends Record<string, unknown>>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));

export function infrastructureRouter(credentials: OciCredentials, fetcher: Fetch, signal: AbortSignal | undefined) {
  const tenancy = credentials.tenancyOcid.trim();
  const call = (request: OciRequest) => ociRequest(credentials, fetcher, signal, request);
  const list = async (request: OciRequest) => {
    const r = await call(request);
    return { items: (r.data ?? []) as JsonValue[], ...(r.nextPage ? { nextPage: r.nextPage } : {}) };
  };
  const one = async (request: OciRequest) => {
    const r = await call(request);
    return { data: r.data as JsonValue, ...(r.etag ? { etag: r.etag } : {}) };
  };
  const inCompartment = <T extends { compartmentId?: string }>(input: T) => ({
    ...input,
    compartmentId: input.compartmentId ?? tenancy,
  });

  return router({
    tenancy: router(
      {
        get: query(
          { description: "Get the tenancy (root compartment), including its home region.", input: object({}), output: One },
          async () => one({ service: "identity", method: "GET", path: `/tenancies/${tenancy}` }),
        ),
        availabilityDomains: query(
          {
            description: "List the region's availability domains, which boot volume attachment listing needs.",
            input: object({}),
            output: List,
          },
          async () =>
            list({ service: "identity", method: "GET", path: "/availabilityDomains", query: { compartmentId: tenancy } }),
        ),
      },
      { title: "Tenancy", description: "The OCI tenancy and its availability domains." },
    ),
    compartments: router(
      {
        list: query(
          {
            description:
              "List compartments under a parent compartment (default: the tenancy). Set subtree to list every level; filter by exact name.",
            input: object({
              compartmentId,
              name: string({ description: "Exact compartment name." }).optional(),
              subtree: boolean({ description: "Include all nested compartments. Only works from the tenancy." }).optional(),
              lifecycleState: string({ description: "ACTIVE, CREATING, INACTIVE, DELETING or DELETED." }).optional(),
              ...page,
            }),
            output: List,
          },
          async (_ctx, input) =>
            list({
              service: "identity",
              method: "GET",
              path: "/compartments",
              query: {
                compartmentId: input.compartmentId ?? tenancy,
                name: input.name,
                compartmentIdInSubtree: input.subtree,
                accessLevel: input.subtree ? "ANY" : undefined,
                lifecycleState: input.lifecycleState,
                limit: input.limit,
                page: input.page,
              },
            }),
        ),
        get: query(
          { description: "Get a compartment.", input: object({ compartmentId: id("compartment") }), output: One },
          async (_ctx, { compartmentId }) =>
            one({ service: "identity", method: "GET", path: `/compartments/${compartmentId}` }),
        ),
        create: mutation(
          {
            description:
              "Create a compartment under a parent (default: the tenancy). Names are unique in the tenancy. IAM writes go to the home region; a new compartment can take a minute to be usable.",
            input: object({
              parentCompartmentId: string({ description: "Parent compartment OCID. Defaults to the tenancy." }).optional(),
              name: string({ minLength: 1 }),
              description: string({ minLength: 1 }),
              freeformTags,
              definedTags,
            }),
            output: One,
            approval: always(),
          },
          async (_ctx, { parentCompartmentId, ...rest }) =>
            one({
              service: "identity",
              method: "POST",
              path: "/compartments",
              body: compact({ compartmentId: parentCompartmentId ?? tenancy, ...rest }),
            }),
        ),
        delete: mutation(
          {
            description:
              "Delete an empty compartment. Deletion runs in the background: the compartment goes to DELETING, then DELETED. It fails while the compartment still holds active resources.",
            input: object({ compartmentId: id("compartment"), ifMatch }),
            output: One,
            approval: always(),
          },
          async (_ctx, { compartmentId, ifMatch }) =>
            one({ service: "identity", method: "DELETE", path: `/compartments/${compartmentId}`, ifMatch }),
        ),
        update: mutation(
          {
            description:
              "Update a compartment's name, description or tags. A tag map replaces the existing map, so send the full map. IAM writes go to the home region.",
            input: object({
              compartmentId: id("compartment"),
              name: string().optional(),
              description: string().optional(),
              freeformTags,
              definedTags,
              ifMatch,
            }),
            output: One,
            approval: always(),
          },
          async (_ctx, { compartmentId, ifMatch, ...body }) =>
            one({ service: "identity", method: "PUT", path: `/compartments/${compartmentId}`, body: compact(body), ifMatch }),
        ),
      },
      { title: "Compartments", description: "Create, inspect, update and delete IAM compartments." },
    ),
    instances: router(
      {
        list: query(
          {
            description: "List compute instances in a compartment.",
            input: object({
              compartmentId,
              displayName: string({ description: "Exact display name." }).optional(),
              lifecycleState: string({ description: "RUNNING, STOPPED, TERMINATED, and so on." }).optional(),
              availabilityDomain: string().optional(),
              ...page,
            }),
            output: List,
          },
          async (_ctx, input) => list({ service: "iaas", method: "GET", path: "/instances", query: inCompartment(input) }),
        ),
        get: query(
          {
            description: "Get a compute instance, with its etag for a safe update.",
            input: object({ instanceId: id("instance") }),
            output: One,
          },
          async (_ctx, { instanceId }) => one({ service: "iaas", method: "GET", path: `/instances/${instanceId}` }),
        ),
        launch: mutation(
          {
            description:
              "Launch a compute instance from an image (see images.list) into a subnet (see subnets.get). For a flexible shape such as VM.Standard.A1.Flex, set ocpus and memoryInGBs. Returns the instance in PROVISIONING; poll instances.get until RUNNING.",
            input: object({
              compartmentId: id("compartment to create the instance in"),
              availabilityDomain: string({ description: "Availability domain name (see tenancy.availabilityDomains)." }),
              shape: string({ description: "Shape name, such as VM.Standard.A1.Flex." }),
              imageId: id("image"),
              subnetId: id("subnet for the primary VNIC"),
              displayName: string().optional(),
              ocpus: number({ description: "OCPUs, for flexible shapes." }).optional(),
              memoryInGBs: number({ description: "Memory in GB, for flexible shapes." }).optional(),
              bootVolumeSizeInGBs: number({ description: "Boot volume size in GB, 50 to 32768. Defaults to the image's size." }).optional(),
              assignPublicIp: boolean({ description: "Give the primary VNIC a public IP. Defaults to the subnet's setting." }).optional(),
              hostnameLabel: string({ description: "Hostname label of the primary VNIC, in the subnet's DNS." }).optional(),
              sshAuthorizedKeys: string({ description: "Public SSH keys for the default user, one per line." }).optional(),
              freeformTags,
              definedTags,
            }),
            output: One,
            approval: always(),
          },
          async (_ctx, input) =>
            one({
              service: "iaas",
              method: "POST",
              path: "/instances",
              body: compact({
                compartmentId: input.compartmentId,
                availabilityDomain: input.availabilityDomain,
                shape: input.shape,
                displayName: input.displayName,
                shapeConfig:
                  input.ocpus === undefined && input.memoryInGBs === undefined
                    ? undefined
                    : compact({ ocpus: input.ocpus, memoryInGBs: input.memoryInGBs }),
                sourceDetails: compact({
                  sourceType: "image",
                  imageId: input.imageId,
                  bootVolumeSizeInGBs: input.bootVolumeSizeInGBs,
                }),
                createVnicDetails: compact({
                  subnetId: input.subnetId,
                  assignPublicIp: input.assignPublicIp,
                  hostnameLabel: input.hostnameLabel,
                }),
                metadata: input.sshAuthorizedKeys ? { ssh_authorized_keys: input.sshAuthorizedKeys } : undefined,
                freeformTags: input.freeformTags,
                definedTags: input.definedTags,
              }),
            }),
        ),
        terminate: mutation(
          {
            description:
              "Terminate an instance. Its boot volume is deleted too unless preserveBootVolume is true. Termination runs in the background: poll instances.get until TERMINATED.",
            input: object({ instanceId: id("instance"), preserveBootVolume: boolean().optional(), ifMatch }),
            output: One,
            approval: always(),
          },
          async (_ctx, { instanceId, preserveBootVolume, ifMatch }) =>
            one({
              service: "iaas",
              method: "DELETE",
              path: `/instances/${instanceId}`,
              query: { preserveBootVolume: preserveBootVolume ?? false },
              ifMatch,
            }),
        ),
        update: mutation(
          {
            description:
              "Update an instance's display name or tags. A tag map replaces the whole existing map: get the instance first and send the merged map with its etag. Omitted fields are unchanged.",
            input: object({ instanceId: id("instance"), displayName: string().optional(), freeformTags, definedTags, ifMatch }),
            output: One,
            approval: always(),
          },
          async (_ctx, { instanceId, ifMatch, ...body }) =>
            one({ service: "iaas", method: "PUT", path: `/instances/${instanceId}`, body: compact(body), ifMatch }),
        ),
        action: mutation(
          {
            description: `Run a power action on an instance: ${instanceActions.join(", ")}. STOP, RESET and REBOOTMIGRATE interrupt running workloads.`,
            input: object({ instanceId: id("instance"), action: string({ description: instanceActions.join(" | ") }), ifMatch }),
            output: One,
            approval: always(),
          },
          async (_ctx, { instanceId, action, ifMatch }) => {
            if (!(instanceActions as readonly string[]).includes(action))
              throw new Error(`Unknown action ${action}. Use one of ${instanceActions.join(", ")}.`);
            return one({ service: "iaas", method: "POST", path: `/instances/${instanceId}`, query: { action }, ifMatch });
          },
        ),
      },
      { title: "Compute instances", description: "List, inspect, launch, rename, tag, power-cycle and terminate compute instances." },
    ),
    images: router(
      {
        list: query(
          {
            description:
              "List images available in a compartment (platform images are listed from any compartment, such as the tenancy), newest first. Filter by operating system, version and compatible shape.",
            input: object({
              compartmentId,
              operatingSystem: string({ description: "Such as `Oracle Linux` or `Canonical Ubuntu`." }).optional(),
              operatingSystemVersion: string({ description: "Such as `9` or `24.04`." }).optional(),
              shape: string({ description: "Only images compatible with this shape, such as VM.Standard.A1.Flex." }).optional(),
              displayName: string().optional(),
              ...page,
            }),
            output: List,
          },
          async (_ctx, input) =>
            list({
              service: "iaas",
              method: "GET",
              path: "/images",
              query: { ...inCompartment(input), sortBy: "TIMECREATED", sortOrder: "DESC" },
            }),
        ),
      },
      { title: "Images", description: "Platform and custom images to launch instances from." },
    ),
    subnets: router(
      {
        get: query(
          {
            description: "Get a subnet, including its DNS label (VNIC hostname labels need one) and whether it allows public IPs.",
            input: object({ subnetId: id("subnet") }),
            output: One,
          },
          async (_ctx, { subnetId }) => one({ service: "iaas", method: "GET", path: `/subnets/${subnetId}` }),
        ),
      },
      { title: "Subnets", description: "Subnets that instances' VNICs attach to." },
    ),
    vnics: router(
      {
        attachments: query(
          {
            description: "List VNIC attachments in a compartment, optionally for one instance. Each has the vnicId vnics.get takes.",
            input: object({
              compartmentId,
              instanceId: string().optional(),
              vnicId: string().optional(),
              availabilityDomain: string().optional(),
              ...page,
            }),
            output: List,
          },
          async (_ctx, input) => list({ service: "iaas", method: "GET", path: "/vnicAttachments", query: inCompartment(input) }),
        ),
        get: query(
          {
            description: "Get a VNIC, including its private and public IPs and hostname label.",
            input: object({ vnicId: id("VNIC") }),
            output: One,
          },
          async (_ctx, { vnicId }) => one({ service: "iaas", method: "GET", path: `/vnics/${vnicId}` }),
        ),
        update: mutation(
          {
            description:
              "Update a VNIC's display name, hostname label or tags. A tag map replaces the existing map. Changing the hostname label changes the VNIC's DNS name in its subnet.",
            input: object({
              vnicId: id("VNIC"),
              displayName: string().optional(),
              hostnameLabel: string().optional(),
              skipSourceDestCheck: boolean().optional(),
              freeformTags,
              definedTags,
              ifMatch,
            }),
            output: One,
            approval: always(),
          },
          async (_ctx, { vnicId, ifMatch, ...body }) =>
            one({ service: "iaas", method: "PUT", path: `/vnics/${vnicId}`, body: compact(body), ifMatch }),
        ),
      },
      { title: "VNICs", description: "Virtual network interface cards and their attachments to instances." },
    ),
    bootVolumes: router(
      {
        list: query(
          {
            description: "List boot volumes in a compartment, optionally in one availability domain.",
            input: object({ compartmentId, availabilityDomain: string().optional(), ...page }),
            output: List,
          },
          async (_ctx, input) => list({ service: "iaas", method: "GET", path: "/bootVolumes", query: inCompartment(input) }),
        ),
        get: query(
          { description: "Get a boot volume.", input: object({ bootVolumeId: id("boot volume") }), output: One },
          async (_ctx, { bootVolumeId }) => one({ service: "iaas", method: "GET", path: `/bootVolumes/${bootVolumeId}` }),
        ),
        attachments: query(
          {
            description:
              "List boot volume attachments in an availability domain (see tenancy.availabilityDomains), optionally for one instance.",
            input: object({
              availabilityDomain: string({ description: "Availability domain name, such as `abcd:EU-MILAN-1-AD-1`." }),
              compartmentId,
              instanceId: string().optional(),
              bootVolumeId: string().optional(),
              ...page,
            }),
            output: List,
          },
          async (_ctx, input) =>
            list({ service: "iaas", method: "GET", path: "/bootVolumeAttachments", query: inCompartment(input) }),
        ),
        update: mutation(
          {
            description:
              "Update a boot volume's display name, tags, size (sizeInGBs only grows) or performance (vpusPerGB). A tag map replaces the existing map.",
            input: object({
              bootVolumeId: id("boot volume"),
              displayName: string().optional(),
              sizeInGBs: number().optional(),
              vpusPerGB: number().optional(),
              freeformTags,
              definedTags,
              ifMatch,
            }),
            output: One,
            approval: always(),
          },
          async (_ctx, { bootVolumeId, ifMatch, ...body }) =>
            one({ service: "iaas", method: "PUT", path: `/bootVolumes/${bootVolumeId}`, body: compact(body), ifMatch }),
        ),
      },
      { title: "Boot volumes", description: "Boot volumes and their attachments to instances." },
    ),
  });
}
