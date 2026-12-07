"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { useAuthStore } from "@/lib/auth/auth-store";
import { getProjectBusinessFacts } from "@/lib/projects/project-client";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Server,
  ShoppingCart,
} from "lucide-react";
import type { DomainSearchResult } from "@/lib/builder/domain-types";
import { DomainPriceLabel } from "./domain-price-label";
import { RegistrantForm } from "./RegistrantForm";
import {
  normalizeSwedishPhone,
  type Registrant,
  type RegistrantDraft,
} from "@/lib/domains/registrant";

type DnsRecord = {
  type: string;
  host: string;
  value: string;
  ttl: number;
};

type LinkResult = {
  success: boolean;
  linked?: boolean;
  domain: string;
  verified: boolean;
  domainConnectUrl?: string | null;
  dnsSetup: { success: boolean; method: string; error?: string } | null;
  dnsInstructions: {
    message: string;
    records: DnsRecord[];
  } | null;
};

type VerifyResult = {
  verified: boolean;
  verification?: Array<{
    type: string;
    domain: string;
    value: string;
    reason: string;
  }>;
};

type DomainManagerStep = "search" | "own" | "buy" | "connect" | "verify" | "purchase";

type DomainOrderStatus = {
  id: string;
  domain: string;
  status: string;
  priceSek: number | null;
  currency: string | null;
  linkedToProject: boolean;
  connectionPending?: boolean;
  needsReview?: boolean;
  refundPending?: boolean;
  renewalSek?: number | null;
};

/**
 * Order states the customer should keep seeing a spinner for. Everything else
 * is terminal and gets a definitive message — a purchase must never leave the
 * customer watching an indeterminate spinner over a real charge.
 */
const IN_FLIGHT_ORDER_STATUSES = new Set(["pending_payment", "paid", "registering"]);

function describeOrderStatus(order: DomainOrderStatus, paidAtStripe = false): {
  tone: "pending" | "success" | "error";
  title: string;
  detail: string;
} {
  if (order.refundPending) return { tone: "pending", title: "Återbetalningen behandlas",
    detail: "Beställningen kunde inte slutföras. Här kan du följa återbetalningen för order " + order.id + "." };
  if (order.needsReview) return { tone: "pending", title: "Vi följer upp köpet hos Loopia",
    detail: "Din betalning är mottagen. Ange ordernummer " + order.id + " om du kontaktar oss." };
  switch (order.status) {
    case "registered":
      return {
        tone: "success",
        title: `${order.domain} är din`,
        detail: order.linkedToProject
          ? "Din domän är registrerad och din sajt är tillgänglig via HTTPS."
          : order.connectionPending ? "Vi kontrollerar DNS och HTTPS för din publicerade sajt."
          : "Du kan se eller koppla domänen i sajtens domäninställningar.",
      };
    case "refunded":
      return {
        tone: "error",
        title: "Köpet gick inte igenom — pengarna är återbetalda",
        detail:
          "Registreringen misslyckades efter betalningen, så beloppet har återbetalats till ditt kort. Du kan försöka igen.",
      };
    case "registration_failed":
      return {
        tone: "error",
        title: "Köpet fastnade",
        detail:
          "Betalningen gick igenom men registreringen misslyckades och kunde inte återbetalas automatiskt. Kontakta oss så löser vi det manuellt.",
      };
    case "expired":
    case "canceled":
      return {
        tone: "error",
        title: "Köpet avbröts",
        detail: "Ingen betalning genomfördes. Domänen är fri att söka på igen.",
      };
    case "paid":
    case "registering":
      return {
        tone: "pending",
        title: "Registrerar domänen",
        detail: "Betalningen är mottagen. Vi registrerar domänen hos registraren nu.",
      };
    default:
      // Stripe already reported the payment; the stored order follows shortly.
      if (paidAtStripe) return { tone: "pending", title: "Betalningen är mottagen",
        detail: "Vi väntar på bekräftelsen från Stripe och registrerar sedan domänen." };
      return {
        tone: "pending",
        title: "Väntar på betalning",
        detail: "Slutför betalningen i Stripe-fönstret för att fortsätta.",
      };
  }
}

type ProgressState = "done" | "active" | "waiting";

/**
 * The three things that happen after the customer pays, in order. A stopped
 * order (refund, expiry, manual review) has no timeline: its message says
 * everything and a half-filled progress list would promise a next step.
 */
function orderProgress(order: DomainOrderStatus): Array<{ label: string; state: ProgressState }> | null {
  if (order.refundPending || order.needsReview) return null;
  if (!["pending_payment", "paid", "registering", "registered"].includes(order.status)) return null;
  const paid = order.status !== "pending_payment";
  const registered = order.status === "registered";
  return [
    { label: "Betalning", state: paid ? "done" : "active" },
    { label: "Registrering hos Loopia", state: registered ? "done" : paid ? "active" : "waiting" },
    {
      label: "Koppling till din sajt",
      state: order.linkedToProject ? "done" : registered && order.connectionPending ? "active" : "waiting",
    },
  ];
}

// The last step is named for what happens in it. A step that is merely current
// must never read as finished, so no step is called "Klart".
const BUY_STEPS = ["Välj domän", "Dina uppgifter", "Betalning", "Registrering"] as const;

/**
 * Where the purchase stepper stands after Stripe, read only from the stored
 * order. A stopped order gets no stepper, for the same reason it gets no
 * progress list. Only a registered order passes the last step.
 */
function purchaseStep(order: DomainOrderStatus | null): number | null {
  if (!order) return 2;
  if (!orderProgress(order)) return null;
  if (order.status === "pending_payment") return 2;
  return order.status === "registered" ? BUY_STEPS.length : 3;
}

/** Mobile touch height. Desktop keeps each control's own size. */
const TAP = "max-sm:h-11";
// The dialog's own close cross: a 44 px target on mobile, icon in the same place.
const CLOSE_TAP =
  "max-sm:[&>[data-slot=dialog-close]]:top-0.5 max-sm:[&>[data-slot=dialog-close]]:right-0.5 max-sm:[&>[data-slot=dialog-close]]:flex max-sm:[&>[data-slot=dialog-close]]:size-11 max-sm:[&>[data-slot=dialog-close]]:items-center max-sm:[&>[data-slot=dialog-close]]:justify-center";

function BuyStepper({ current }: { current: number }) {
  return (
    <ol className="flex items-center gap-1.5 text-xs" aria-label="Steg i domänköpet">
      {BUY_STEPS.map((label, index) => (
        <li
          key={label}
          aria-current={index === current ? "step" : undefined}
          className={`flex items-center gap-1.5 ${
            index === current ? "text-foreground font-semibold" : "text-muted-foreground"
          }`}
        >
          <span
            className={`flex h-5 w-5 items-center justify-center rounded-full border text-[10px] ${
              index < current
                ? "border-brand-teal bg-brand-teal text-white"
                : index === current
                  ? "border-brand-teal text-brand-teal"
                  : "border-border"
            }`}
          >
            {index < current ? <CheckCircle2 className="h-3 w-3" aria-hidden /> : index + 1}
          </span>
          <span className={index === current ? "" : "hidden sm:inline"}>{label}</span>
          {index < BUY_STEPS.length - 1 && <span className="bg-border h-px w-3" aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

/** Split "Anna Maria Exempel" into the two name fields the registry asks for. */
function splitName(name: string | null | undefined): { firstname: string; lastname: string } {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return { firstname: parts[0] ?? "", lastname: "" };
  return { firstname: parts.slice(0, -1).join(" "), lastname: parts[parts.length - 1] };
}

type DomainManagerProps = {
  open: boolean;
  onClose: () => void;
  /** Engine chat id. The server resolves the correct hosting project from it. */
  chatId: string | null;
  deploymentId?: string | null;
  /** App project id. Lets the holder form start from the site's saved company details. */
  projectId?: string | null;
};

function ProviderBadge({ provider }: { provider: DomainSearchResult["provider"] }) {
  if (provider === "vercel") {
    return (
      <Badge variant="secondary" className="gap-1 text-[10px]">
        <Server className="h-2.5 w-2.5" />
        Registrar
      </Badge>
    );
  }
  if (provider === "loopia") {
    return (
      <Badge variant="secondary" className="gap-1 bg-emerald-500/10 text-[10px] text-emerald-700 dark:text-emerald-400">
        <Globe className="h-2.5 w-2.5" />
        Loopia
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="gap-1 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-400">
      <Globe className="h-2.5 w-2.5" />
      {provider === "none" ? "Okänd" : "DNS"}
    </Badge>
  );
}

export function DomainManager({ open, onClose, chatId, deploymentId, projectId }: DomainManagerProps) {
  const accountName = useAuthStore((state) => state.user?.name ?? null);
  const accountEmail = useAuthStore((state) => state.user?.email ?? null);
  const [holderPrefill, setHolderPrefill] = useState<Partial<RegistrantDraft> | undefined>(undefined);
  const [step, setStep] = useState<DomainManagerStep>("search");
  const [query, setQuery] = useState("");
  const [ownQuery, setOwnQuery] = useState("");
  const [results, setResults] = useState<DomainSearchResult[] | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selectedDomain, setSelectedDomain] = useState<DomainSearchResult | null>(null);
  const [isLinking, setIsLinking] = useState(false);
  const [linkResult, setLinkResult] = useState<LinkResult | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [saveWarning, setSaveWarning] = useState<string | null>(null);
  const [verifyStatus, setVerifyStatus] = useState<VerifyResult | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isPurchasing, setIsPurchasing] = useState(false);
  const [purchaseError, setPurchaseError] = useState<string | null>(null);
  const [purchaseNotice, setPurchaseNotice] = useState<string | null>(null);
  const [orderStatus, setOrderStatus] = useState<DomainOrderStatus | null>(null);
  // The customer came back from Stripe without paying. The stored order, not
  // the return URL, says whether that purchase can still be continued.
  const [checkoutLeft, setCheckoutLeft] = useState(false);
  const startedOrder = checkoutLeft && orderStatus?.status === "pending_payment" ? orderStatus : null;
  const verifyIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const orderIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const orderRequestRef = useRef<AbortController | null>(null);
  // True while the error on screen came from reading the order. Only that
  // error is cleared by the next successful read: a reason from the purchase
  // route (the payment page could not be opened) stays until the customer acts.
  const orderReadFailedRef = useRef(false);
  const stopOrderPolling = useCallback(() => {
    orderRequestRef.current?.abort();
    orderRequestRef.current = null;
    if (orderIntervalRef.current) clearInterval(orderIntervalRef.current);
    orderIntervalRef.current = null;
  }, []);

  // Request-token for the fire-and-forget background save. Bumped on every
  // dialog reset so a slow save from a previous link cannot land after the
  // dialog has been closed/reopened and write a warning onto newer state.
  const saveGenerationRef = useRef(0);
  // Request-token for domain searches. Bumped at the start of every search
  // (and on dialog reset) so that two concurrent searches (e.g. a double
  // click) resolving out of order cannot write stale results / error onto
  // a newer search.
  const searchGenerationRef = useRef(0);

  useEffect(() => {
    if (!open) {
      saveGenerationRef.current += 1;
      searchGenerationRef.current += 1;
      setStep("search");
      setQuery("");
      setOwnQuery("");
      setResults(null);
      setSearchError(null);
      // Clear the search spinner here too: handleSearch's finally only resets
      // it when the captured generation still matches, so a search in flight
      // when the dialog closes would otherwise leave the Sok button stuck
      // disabled until the component unmounts.
      setIsSearching(false);
      setSelectedDomain(null);
      setIsLinking(false);
      setLinkResult(null);
      setLinkError(null);
      setVerifyError(null);
      setSaveWarning(null);
      setVerifyStatus(null);
      setIsVerifying(false);
      setIsPurchasing(false);
      setPurchaseError(null);
      setPurchaseNotice(null);
      setOrderStatus(null);
      setCheckoutLeft(false);
      setHolderPrefill(undefined);
      if (verifyIntervalRef.current) {
        clearInterval(verifyIntervalRef.current);
        verifyIntervalRef.current = null;
      }
      stopOrderPolling();
    }
  }, [open, stopOrderPolling]);

  useEffect(() => {
    return () => {
      if (verifyIntervalRef.current) {
        clearInterval(verifyIntervalRef.current);
      }
      stopOrderPolling();
    };
  }, [stopOrderPolling]);

  const handleSearch = useCallback(async () => {
    if (!query.trim()) return;
    const gen = ++searchGenerationRef.current;
    setIsSearching(true);
    setResults(null);
    setSearchError(null);
    try {
      const res = await fetch("/api/domains/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: query.trim() }),
      });
      const data = await res.json();
      if (searchGenerationRef.current !== gen) return;
      if (!res.ok) throw new Error(data.error || "Sökning misslyckades");
      setResults(data.results ?? []);
    } catch (err) {
      if (searchGenerationRef.current !== gen) return;
      setResults(null);
      setSearchError(err instanceof Error ? err.message : "Sökning misslyckades");
      console.error("[DomainManager] Search error:", err);
    } finally {
      if (searchGenerationRef.current === gen) setIsSearching(false);
    }
  }, [query]);

  const handleSelectDomain = useCallback((domain: DomainSearchResult) => {
    setSelectedDomain(domain);
    setLinkError(null);
    setStep("connect");
  }, []);

  const handleBuyDomain = useCallback((domain: DomainSearchResult) => {
    setSelectedDomain(domain);
    setPurchaseError(null);
    setLinkError(null);
    // The holder form shows both prices. Without them there is nothing to
    // approve, so the customer gets the registrar guide instead.
    setStep(domain.price != null && domain.renewalSek != null ? "buy" : "connect");
  }, []);

  // The holder form starts from what the account and the site already say.
  // Reading the site's company details is best effort: a miss leaves the
  // fields empty and never blocks the purchase.
  useEffect(() => {
    if (step !== "buy") return;
    const account: Partial<RegistrantDraft> = { ...splitName(accountName), email: accountEmail ?? "" };
    setHolderPrefill((current) => current ?? account);
    if (!projectId) return;
    let cancelled = false;
    getProjectBusinessFacts(projectId)
      .then((facts) => {
        if (cancelled || !facts) return;
        const { phone, email, orgNumber, address } = facts.contact;
        setHolderPrefill({
          ...account,
          email: email ?? account.email,
          phone: phone ? normalizeSwedishPhone(phone) : "",
          orgno: orgNumber ?? "",
          street: address?.street ?? "",
          zip: address?.postalCode ?? "",
          city: address?.city ?? "",
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [step, projectId, accountName, accountEmail]);

  /**
   * Poll one order until it reaches a terminal state.
   *
   * The registrar call happens in the Stripe webhook, not in the browser's
   * request, so the tab that comes back from Stripe genuinely does not know
   * the outcome yet. Polling is what turns "you paid, good luck" into a
   * definite answer.
   */
  const startOrderPolling = useCallback((orderId: string) => {
    stopOrderPolling();
    const request = new AbortController();
    orderRequestRef.current = request;
    let inFlight = false;
    const poll = async () => {
      if (inFlight || request.signal.aborted) return;
      inFlight = true;
      try {
        const res = await fetch(
          `/api/domains/purchase?orderId=${encodeURIComponent(orderId)}`,
          { signal: request.signal },
        );
        const data = await res.json().catch(() => null);
        if (request.signal.aborted) return;
        if (!res.ok || !data?.order) {
          orderReadFailedRef.current = true;
          setPurchaseError(data?.error ?? "Kunde inte läsa ordern just nu.");
          if ([401, 404].includes(res.status)) stopOrderPolling();
          return;
        }
        if (orderReadFailedRef.current) {
          orderReadFailedRef.current = false;
          setPurchaseError(null);
        }
        setOrderStatus(data.order as DomainOrderStatus);
        const pending = IN_FLIGHT_ORDER_STATUSES.has(data.order.status) || data.order.refundPending || data.order.connectionPending;
        if (!pending || data.order.needsReview) stopOrderPolling();
      } catch (err) {
        if (!request.signal.aborted) console.error("[DomainManager] Order poll failed:", err);
      } finally {
        inFlight = false;
      }
    };

    void poll();
    orderIntervalRef.current = setInterval(poll, 12_000);
  }, [stopOrderPolling]);

  // Coming back from Stripe: the redirect carries the order id, so the dialog
  // resumes on the purchase step instead of dropping the customer on a blank
  // search with no trace of the payment they just made. A canceled return
  // shows the started purchase, so the customer can continue it or start over.
  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const orderId = params.get("domainOrder");
    if (!orderId) return;
    setCheckoutLeft(params.get("domainPurchase") === "canceled");
    setStep("purchase");
    startOrderPolling(orderId);
  }, [open, startOrderPolling]);

  /**
   * Follow the purchase route's answer: to Stripe when there is a payment
   * page, to the order's status when the payment already went through.
   * Returns false when the answer is an error for the caller to show.
   */
  const followCheckout = useCallback(
    (res: Response, data: { url?: unknown; outcome?: unknown; orderId?: unknown } | null) => {
      if (res.ok && typeof data?.url === "string") {
        window.location.href = data.url;
        return true;
      }
      if (res.ok && data?.outcome === "already_paid" && typeof data.orderId === "string") {
        setCheckoutLeft(false);
        setIsPurchasing(false);
        setPurchaseNotice("Köpet är redan betalt. Du behöver inte betala igen.");
        setStep("purchase");
        startOrderPolling(data.orderId);
        return true;
      }
      return false;
    },
    [startOrderPolling],
  );

  const handlePurchase = useCallback(
    async (selected: DomainSearchResult, registrant: Registrant) => {
      if (!chatId) {
        setPurchaseError("Chatten saknas — kan inte köpa domän härifrån.");
        return;
      }
      setIsPurchasing(true);
      setPurchaseError(null);
      try {
        const res = await fetch("/api/domains/purchase", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ domain: selected.domain, chatId, registrant, priceSek: selected.price, renewalSek: selected.renewalSek }),
        });
        const data = await res.json().catch(() => null);
        if (!followCheckout(res, data)) throw new Error(data?.error || "Kunde inte starta köpet.");
      } catch (err) {
        setPurchaseError(err instanceof Error ? err.message : "Kunde inte starta köpet.");
        setIsPurchasing(false);
      }
    },
    [chatId, followCheckout],
  );

  // Back to the same payment page. The holder details stay on the server, so
  // the customer does not have to type them again.
  const handleResumeCheckout = useCallback(
    async (orderId: string) => {
      setIsPurchasing(true);
      orderReadFailedRef.current = false;
      setPurchaseError(null);
      try {
        const res = await fetch("/api/domains/purchase", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resumeOrderId: orderId }),
        });
        const data = await res.json().catch(() => null);
        if (!followCheckout(res, data)) throw new Error(data?.error || "Kunde inte öppna betalningen.");
      } catch (err) {
        setPurchaseError(err instanceof Error ? err.message : "Kunde inte öppna betalningen.");
        setIsPurchasing(false);
      }
    },
    [followCheckout],
  );

  // New details start a new purchase. The server closes the old payment page
  // with Stripe before it replaces the reservation.
  const handleChangeDetails = useCallback(
    (order: DomainOrderStatus) => {
      stopOrderPolling();
      setPurchaseError(null);
      if (order.priceSek == null || order.renewalSek == null) {
        setQuery(order.domain);
        setStep("search");
        return;
      }
      setSelectedDomain({
        domain: order.domain,
        available: true,
        purchasable: true,
        provider: "loopia",
        price: order.priceSek,
        renewalSek: order.renewalSek,
        currency: order.currency ?? "SEK",
        purchaseUrl: null,
        error: null,
      });
      setStep("buy");
    },
    [stopOrderPolling],
  );

  const startedOrderActions = (order: DomainOrderStatus) => (
    <div className="mt-3 flex flex-col gap-2 sm:flex-row">
      <Button
        className={"flex-1 " + TAP}
        disabled={isPurchasing}
        onClick={() => void handleResumeCheckout(order.id)}
      >
        {isPurchasing && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
        Fortsätt till betalningen
      </Button>
      <Button
        variant="outline"
        className={"flex-1 " + TAP}
        disabled={isPurchasing}
        onClick={() => handleChangeDetails(order)}
      >
        Ändra uppgifter
      </Button>
    </div>
  );

  const startVerifyPolling = useCallback(
    (domain: string) => {
      if (verifyIntervalRef.current) {
        clearInterval(verifyIntervalRef.current);
      }

      const poll = async () => {
        if (!chatId) return;
        setIsVerifying(true);
        try {
          const res = await fetch("/api/domains/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ domain, chatId }),
          });
          const data = await res.json().catch(() => null);
          if (res.status === 409) {
            // Site not published yet — stop polling and surface it clearly.
            setVerifyError(
              "Sajten är inte publicerad ännu. Publicera sajten först för att verifiera domänen.",
            );
            if (verifyIntervalRef.current) {
              clearInterval(verifyIntervalRef.current);
              verifyIntervalRef.current = null;
            }
            return;
          }
          if (res.ok && data) {
            setVerifyError(null);
            setVerifyStatus({ verified: data.verified, verification: data.verification });
            if (data.verified && verifyIntervalRef.current) {
              clearInterval(verifyIntervalRef.current);
              verifyIntervalRef.current = null;
            }
          }
        } catch {
          // polling continues
        } finally {
          setIsVerifying(false);
        }
      };

      void poll();
      verifyIntervalRef.current = setInterval(poll, 10_000);
    },
    [chatId],
  );

  const ownDomainResult = useCallback((domain: string): DomainSearchResult => {
    return {
      domain,
      available: false,
      purchasable: false,
      provider: "none",
      price: null,
      currency: "SEK",
      purchaseUrl: null,
      error: null,
    };
  }, []);

  const handleOwnLink = useCallback(async () => {
    const domain = ownQuery.trim().toLowerCase();
    if (!domain || !chatId) return;
    setSelectedDomain(ownDomainResult(domain));
    setIsLinking(true);
    setLinkError(null);
    setSaveWarning(null);
    try {
      const res = await fetch("/api/domains/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain, chatId }),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 409) {
        throw new Error(
          "Sajten är inte publicerad ännu. Publicera sajten först för att koppla en domän.",
        );
      }
      if (!res.ok) throw new Error(data?.error || "Kunde inte koppla domän");
      setLinkResult(data);
      setStep("verify");
      startVerifyPolling(domain);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : "Okänt fel");
    } finally {
      setIsLinking(false);
    }
  }, [ownQuery, chatId, ownDomainResult, startVerifyPolling]);

  const handleLink = useCallback(async () => {
    if (!selectedDomain || !chatId) return;
    setIsLinking(true);
    setLinkError(null);
    setSaveWarning(null);
    try {
      const res = await fetch("/api/domains/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain: selectedDomain.domain,
          chatId,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 409) {
        throw new Error(
          "Sajten är inte publicerad ännu. Publicera sajten först för att koppla en domän.",
        );
      }
      if (!res.ok) throw new Error(data?.error || "Kunde inte koppla domän");
      setLinkResult(data);

      if (deploymentId) {
        // Persist the linked domain on the deployment record. The link
        // itself already succeeded, so a save failure is non-blocking —
        // but it must be surfaced (the domain would otherwise silently
        // not persist on the deployment). Guard against stale writes: if
        // the dialog has been reset (closed/reopened) before the save
        // resolves, the captured generation no longer matches and we drop
        // the warning instead of writing onto a newer verify step.
        const saveGen = saveGenerationRef.current;
        const saveDomain = selectedDomain.domain;
        void (async () => {
          try {
            const saveRes = await fetch("/api/domains/save", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                deploymentId,
                domain: saveDomain,
              }),
            });
            if (saveGenerationRef.current !== saveGen) return;
            if (!saveRes.ok) {
              const saveData = (await saveRes.json().catch(() => null)) as
                | { error?: string }
                | null;
              if (saveGenerationRef.current !== saveGen) return;
              setSaveWarning(
                saveData?.error ||
                  "Domänen kopplades men kunde inte sparas på publiceringen.",
              );
            }
          } catch {
            if (saveGenerationRef.current !== saveGen) return;
            setSaveWarning(
              "Domänen kopplades men kunde inte sparas på publiceringen.",
            );
          }
        })();
      }

      setStep("verify");
      startVerifyPolling(selectedDomain.domain);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : "Okänt fel");
    } finally {
      setIsLinking(false);
    }
  }, [selectedDomain, chatId, deploymentId, startVerifyPolling]);

  const handleManualVerify = useCallback(() => {
    if (!selectedDomain) return;
    startVerifyPolling(selectedDomain.domain);
  }, [selectedDomain, startVerifyPolling]);

  const copyToClipboard = useCallback((text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
  }, []);

  return (
    <Dialog open={open} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className={"max-h-[90dvh] max-w-lg overflow-y-auto " + CLOSE_TAP}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Globe className="h-5 w-5" />
            {step === "search" && "Hitta eller koppla domän"}
            {step === "own" && "Jag har redan en domän"}
            {step === "buy" && "Köp domän"}
            {step === "connect" && "Koppla domän"}
            {step === "verify" && "Verifiera domän"}
            {step === "purchase" && "Domänköp"}
          </DialogTitle>
          <DialogDescription>
            {step === "search" && "Sök ett namn så ser du vilka adresser som är lediga."}
            {step === "buy" && `Registrera ${selectedDomain?.domain} i ditt eller företagets namn.`}
            {step === "own" && "Koppla en domän du redan äger. Ingen tillgänglighetskontroll eller köp."}
            {step === "connect" && `Koppla ${selectedDomain?.domain} till ditt projekt.`}
            {step === "verify" && "Verifiera att DNS-inställningarna är korrekta."}
            {step === "purchase" && "Status för ditt domänköp."}
          </DialogDescription>
        </DialogHeader>

        {step === "buy" && <BuyStepper current={1} />}
        {step === "purchase" && purchaseStep(orderStatus) !== null && (
          <BuyStepper current={purchaseStep(orderStatus)!} />
        )}

        <div className="space-y-4">
          {/* Purchase status (returning from Stripe) */}
          {step === "purchase" && (
            <div className="border-border rounded-lg border p-4">
              {purchaseError && <p role="alert" className="text-sm text-red-600">{purchaseError}</p>}
              {purchaseNotice && <p role="status" className="text-brand-teal mb-2 text-sm font-medium">{purchaseNotice}</p>}
              {startedOrder ? (
                <>
                  <div className="flex items-start gap-2">
                    <span className="mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden />
                    <div>
                      <p className="font-semibold">Köpet av {startedOrder.domain} är påbörjat</p>
                      <p className="text-muted-foreground mt-1 text-sm">
                        Du har inte betalat ännu. Fortsätt där du var, eller ändra uppgifterna och börja om.
                      </p>
                    </div>
                  </div>
                  {startedOrder.priceSek != null && (
                    <p className="text-muted-foreground mt-3 text-xs">
                      {startedOrder.domain} · {startedOrder.priceSek} {startedOrder.currency ?? "SEK"} första året
                      {startedOrder.renewalSek != null && ` · Förnyelse ${startedOrder.renewalSek} kr/år`}
                    </p>
                  )}
                  {startedOrderActions(startedOrder)}
                </>
              ) : orderStatus ? (
                (() => {
                  const described = describeOrderStatus(orderStatus, Boolean(purchaseNotice));
                  return (
                    <>
                      <div className="flex items-start gap-2">
                        {described.tone === "pending" && (
                          <Loader2 className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0 animate-spin" />
                        )}
                        {described.tone === "success" && (
                          <CheckCircle2 className="text-brand-teal mt-0.5 h-4 w-4 shrink-0" />
                        )}
                        {described.tone === "error" && (
                          <span className="mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full bg-red-400" />
                        )}
                        <div>
                          <p className="font-semibold">{described.title}</p>
                          <p className="text-muted-foreground mt-1 text-sm">
                            {described.detail}
                          </p>
                        </div>
                      </div>
                      {orderProgress(orderStatus) && (
                        <ol className="mt-4 space-y-2" aria-label="Så långt har köpet kommit">
                          {orderProgress(orderStatus)!.map((stage) => (
                            <li key={stage.label} className="flex items-center gap-2 text-sm">
                              {stage.state === "done" ? (
                                <CheckCircle2 className="text-brand-teal h-4 w-4 shrink-0" aria-hidden />
                              ) : stage.state === "active" ? (
                                <Loader2 className="text-muted-foreground h-4 w-4 shrink-0 animate-spin" aria-hidden />
                              ) : (
                                <span className="border-border inline-block h-4 w-4 shrink-0 rounded-full border" aria-hidden />
                              )}
                              <span className={stage.state === "waiting" ? "text-muted-foreground" : ""}>
                                {stage.label}
                                <span className="sr-only">
                                  {stage.state === "done" ? " klar" : stage.state === "active" ? " pågår" : " väntar"}
                                </span>
                              </span>
                            </li>
                          ))}
                        </ol>
                      )}
                      {orderStatus.priceSek != null && (
                        <p className="text-muted-foreground mt-3 text-xs">
                          {orderStatus.domain} · {orderStatus.priceSek}{" "}
                          {orderStatus.currency ?? "SEK"} första året
                          {orderStatus.renewalSek != null && ` · Förnyelse ${orderStatus.renewalSek} kr/år`}
                        </p>
                      )}
                    </>
                  );
                })()
              ) : (
                <div className="text-muted-foreground flex items-center gap-2 text-sm">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Hämtar status för ditt köp...
                </div>
              )}
              <Separator className="my-3" />
              {orderStatus?.status === "registered" && orderStatus.linkedToProject && (
                <Button
                  className={"mb-2 w-full " + TAP}
                  onClick={() => window.open(`https://${orderStatus.domain}`, "_blank", "noopener,noreferrer")}
                >
                  Besök {orderStatus.domain} <ExternalLink className="ml-1 h-3.5 w-3.5" />
                </Button>
              )}
              <Button variant={startedOrder ? "ghost" : "outline"} className={"w-full " + TAP} onClick={() => {
                stopOrderPolling();
                setPurchaseNotice(null);
                setPurchaseError(null);
                const url = new URL(window.location.href);
                url.searchParams.delete("domainOrder");
                url.searchParams.delete("domainPurchase");
                window.history.replaceState(window.history.state, "", url);
                setStep("search");
              }}>
                <ArrowLeft className="mr-1 h-3.5 w-3.5" />
                Tillbaka till domänsök
              </Button>
            </div>
          )}

          {/* Step 1: Search */}
          {step === "search" && (
            <>
              <div className="flex gap-2">
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleSearch()}
                  placeholder="t.ex. mittforetag.se"
                  disabled={isSearching}
                  className={TAP}
                />
                <Button onClick={handleSearch} disabled={isSearching || !query.trim()} className={TAP}>
                  {isSearching ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Search className="h-4 w-4" />
                  )}
                  <span className="ml-1.5">Sök</span>
                </Button>
              </div>

              {searchError && (
                <div className="rounded-md border border-red-200 bg-red-50 p-2.5 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-400">
                  {searchError}
                </div>
              )}

              {startedOrder && results?.some((r) => r.domain === startedOrder.domain) && (
                <div role="status" className="rounded-md border border-amber-300/60 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
                  <p className="font-medium">Du har ett påbörjat köp av {startedOrder.domain}</p>
                  <p className="text-muted-foreground mt-1 text-xs">Det är inte betalt ännu.</p>
                  {startedOrderActions(startedOrder)}
                </div>
              )}

              {results && results.length > 0 && (
                <div className="space-y-1.5">
                  {results.map((r) => (
                    <div
                      key={r.domain}
                      className={`flex items-center justify-between rounded-lg border px-3 py-2.5 text-sm transition-colors ${
                        r.available === true
                          ? "border-brand-teal/30 bg-brand-teal/5 hover:bg-brand-teal/10"
                          : r.available === false
                            ? "border-border bg-muted/20 opacity-60"
                            : "border-border bg-muted/10 opacity-80"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-block h-2 w-2 rounded-full ${
                            r.available === true
                              ? "bg-brand-teal"
                              : r.available === false
                                ? "bg-red-400"
                                : "bg-amber-400"
                          }`}
                        />
                        <span className="font-medium">{r.domain}</span>
                        <ProviderBadge provider={r.provider} />
                      </div>
                      <div className="flex items-center gap-2">
                        {r.available === true && (
                          <>
                            <DomainPriceLabel result={r} />
                            {r.purchasable ? (
                              <Button
                                size="sm"
                                onClick={() => handleBuyDomain(r)}
                                disabled={isPurchasing || !chatId}
                                className={"h-7 text-xs " + TAP}
                              >
                                {isPurchasing ? (
                                  <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                                ) : (
                                  <ShoppingCart className="mr-1 h-3 w-3" />
                                )}
                                Köp
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleSelectDomain(r)}
                                className={"h-7 text-xs " + TAP}
                              >
                                Välj
                              </Button>
                            )}
                          </>
                        )}
                        {r.available !== true && (
                          <>
                            <span className={`text-xs ${r.available === false ? "text-red-400" : "text-amber-500"}`}>
                              {r.available === false ? "Upptagen" : "Okänt"}
                            </span>
                            <Button
                              size="sm"
                              variant="ghost"
                              className={"h-7 px-2 text-xs " + TAP}
                              onClick={() => {
                                setOwnQuery(r.domain);
                                setLinkError(null);
                                setStep("own");
                              }}
                            >
                              Den är min
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {results?.some((r) => r.available === true) && !results.some((r) => r.purchasable) && (
                <p className="text-muted-foreground rounded-md border border-dashed p-2.5 text-xs">
                  Köp direkt här är inte öppet ännu. Välj en ledig domän så visar vi hur du köper den hos
                  en registrar och kopplar den till din sajt.
                </p>
              )}

              {purchaseError && (
                <div className="rounded-md border border-red-200 bg-red-50 p-2.5 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-400">
                  {purchaseError}
                </div>
              )}

              {results && results.length === 0 && (
                <p className="text-muted-foreground text-center text-sm">
                  Inga resultat hittades.
                </p>
              )}

              <Button
                type="button"
                variant="outline"
                className={"w-full " + TAP}
                onClick={() => {
                  setLinkError(null);
                  setStep("own");
                }}
              >
                Jag har redan en domän
              </Button>
            </>
          )}

          {step === "buy" && selectedDomain && selectedDomain.price != null && selectedDomain.renewalSek != null && (
            <>
              <Button variant="ghost" size="sm" onClick={() => setStep("search")} className={TAP}>
                <ArrowLeft className="mr-1 h-3.5 w-3.5" />
                Tillbaka
              </Button>
              <div className="border-border flex items-center justify-between rounded-lg border p-3">
                <p className="font-semibold">{selectedDomain.domain}</p>
                <Badge variant="outline" className="text-brand-teal border-brand-teal/30">
                  Ledig
                </Badge>
              </div>
              {startedOrder?.domain === selectedDomain.domain && (
                <p className="text-muted-foreground text-xs">
                  Du har redan ett påbörjat köp av {selectedDomain.domain}. Med nya uppgifter stänger vi den förra
                  betalningen innan du skickas vidare.
                </p>
              )}
              <RegistrantForm
                key={selectedDomain.domain}
                domain={selectedDomain.domain}
                price={selectedDomain.price}
                renewal={selectedDomain.renewalSek}
                busy={isPurchasing || !chatId}
                initial={holderPrefill}
                submit={(holder) => void handlePurchase(selectedDomain, holder)}
              />
              {purchaseError && (
                <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-2.5 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-400">
                  {purchaseError}
                </div>
              )}
            </>
          )}

          {step === "own" && (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setStep("search")}
                className={"mb-2 " + TAP}
              >
                <ArrowLeft className="mr-1 h-3.5 w-3.5" />
                Tillbaka
              </Button>
              <div className="space-y-3">
                <Input
                  value={ownQuery}
                  onChange={(e) => setOwnQuery(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void handleOwnLink()}
                  placeholder="exempel.se"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={isLinking}
                  className={TAP}
                />
                <p className="text-muted-foreground text-xs">
                  Ingen sökning, priskoll eller köpoffert. Domänen måste redan vara din.
                </p>
                {linkError && (
                  <div className="rounded-md border border-red-200 bg-red-50 p-2.5 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-400">
                    {linkError}
                  </div>
                )}
                <Button
                  onClick={() => void handleOwnLink()}
                  disabled={isLinking || !ownQuery.trim() || !chatId}
                  className={"w-full " + TAP}
                >
                  {isLinking ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Link2 className="mr-2 h-4 w-4" />
                  )}
                  Koppla {ownQuery.trim() || "domän"}
                </Button>
                {!chatId && (
                  <p className="text-muted-foreground text-center text-xs">
                    Publicera sajten först för att kunna koppla domän.
                  </p>
                )}
              </div>
            </>
          )}

          {/* Step 2: Connect */}
          {step === "connect" && selectedDomain && (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setStep("search")}
                className={"mb-2 " + TAP}
              >
                <ArrowLeft className="mr-1 h-3.5 w-3.5" />
                Tillbaka
              </Button>

              <div className="border-border rounded-lg border p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-semibold">{selectedDomain.domain}</p>
                    <div className="mt-1 flex items-center gap-2">
                      <ProviderBadge provider={selectedDomain.provider} />
                      <DomainPriceLabel result={selectedDomain} />
                    </div>
                  </div>
                  {selectedDomain.available === true && (
                    <Badge variant="outline" className="text-brand-teal border-brand-teal/30">
                      Ledig
                    </Badge>
                  )}
                </div>

                {selectedDomain.available === true ? (
                  <>
                    <Separator className="my-3" />
                    <ol className="space-y-3 text-sm">
                      <li className="flex gap-2">
                        <span className="border-border flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px]">1</span>
                        <span>
                          Köp domänen hos en registrar. Den går inte att köpa via Sajtmaskin ännu
                          {selectedDomain.priceEstimated ? " och priset ovan är en uppskattning." : "."}
                          {selectedDomain.purchaseUrl && (
                            <a
                              href={selectedDomain.purchaseUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-brand-teal hover:text-brand-teal/80 mt-1 flex items-center gap-1 font-medium max-sm:min-h-11"
                            >
                              Köp {selectedDomain.domain} hos registrar <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                        </span>
                      </li>
                      <li className="flex gap-2">
                        <span className="border-border flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px]">2</span>
                        <span>Kom tillbaka hit och koppla den. Då visar vi de DNS-poster din sajt behöver.</span>
                      </li>
                    </ol>
                    <Separator className="my-3" />
                  </>
                ) : (
                  <>
                    <Separator className="my-3" />
                    <p className="text-muted-foreground mb-3 text-sm">
                      För en domän du redan äger visar vi de DNS-poster din publicerade sajt behöver.
                    </p>
                  </>
                )}

                {linkError && (
                  <div className="mb-3 rounded-md border border-red-200 bg-red-50 p-2.5 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-400">
                    {linkError}
                  </div>
                )}

                <Button
                  onClick={handleLink}
                  disabled={isLinking || !chatId}
                  className={"w-full " + TAP}
                >
                  {isLinking ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Link2 className="mr-2 h-4 w-4" />
                  )}
                  Koppla {selectedDomain.domain}
                </Button>

                {!chatId && (
                  <p className="text-muted-foreground mt-2 text-center text-xs">
                    Publicera sajten först för att kunna koppla domän.
                  </p>
                )}
              </div>
            </>
          )}

          {/* Step 3: Verify */}
          {step === "verify" && selectedDomain && (
            <>
              <div className="border-border rounded-lg border p-4">
                <div className="flex items-center gap-3">
                  {verifyStatus?.verified ? (
                    <CheckCircle2 className="h-6 w-6 shrink-0 text-green-500" />
                  ) : (
                    <RefreshCw
                      className={`h-6 w-6 shrink-0 text-amber-500 ${isVerifying ? "animate-spin" : ""}`}
                    />
                  )}
                  <div>
                    <p className="font-semibold">{selectedDomain.domain}</p>
                    <p className={`text-sm ${verifyStatus?.verified ? "text-green-600 dark:text-green-400" : "text-amber-600 dark:text-amber-400"}`}>
                      {verifyStatus?.verified
                        ? "Verifierad! Domänen är klar."
                        : "Väntar på DNS-propagering..."}
                    </p>
                    {verifyStatus?.verified ? (
                      <p className="text-muted-foreground mt-1 text-xs">
                        Den är nu sajtens publika adress. Publicera igen om SEO
                        är aktiverat, så sitemap och metadata byter domän.
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>

              {verifyError && (
                <div className="rounded-md border border-red-200 bg-red-50 p-2.5 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-400">
                  {verifyError}
                </div>
              )}

              {saveWarning && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-sm text-amber-700 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-400">
                  {saveWarning}
                </div>
              )}

              {linkResult?.dnsSetup?.success && (
                <div className="rounded-md border border-green-200 bg-green-50 p-3 text-sm dark:border-green-900 dark:bg-green-950/50">
                  <p className="font-medium text-green-700 dark:text-green-400">
                    DNS konfigurerades automatiskt via {linkResult.dnsSetup.method === "loopia" ? "Loopia" : "hostingleverantören"}.
                  </p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    Det kan ta upp till 48 timmar för DNS att propagera, men vanligtvis går det snabbare.
                  </p>
                </div>
              )}

              {linkResult?.dnsSetup && !linkResult.dnsSetup.success && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-sm text-amber-700 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-400">
                  Domänen kopplades men automatisk DNS-konfiguration misslyckades.
                  {linkResult.dnsSetup.error ? ` ${linkResult.dnsSetup.error}` : ""}
                  {linkResult.dnsInstructions
                    ? " Konfigurera DNS manuellt enligt instruktionerna nedan."
                    : ""}
                </div>
              )}

              {linkResult?.domainConnectUrl && (
                <a href={linkResult.domainConnectUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center text-sm font-medium underline max-sm:min-h-11">
                  Godkänn DNS-kopplingen hos din leverantör
                </a>
              )}

              {linkResult?.dnsInstructions && (
                <div className="space-y-3">
                  <p className="text-muted-foreground text-sm">
                    {linkResult.dnsInstructions.message}
                  </p>
                  <div className="border-border rounded-lg border">
                    <div className="bg-muted/50 grid grid-cols-4 gap-2 rounded-t-lg border-b px-3 py-2 text-xs font-medium">
                      <span>Typ</span>
                      <span>Namn</span>
                      <span className="col-span-2">Värde</span>
                    </div>
                    {linkResult.dnsInstructions.records.map((record, i) => (
                      <div
                        key={i}
                        className="border-border grid grid-cols-4 gap-2 border-b px-3 py-2.5 text-xs last:border-b-0"
                      >
                        <Badge variant="outline" className="w-fit text-[10px]">
                          {record.type}
                        </Badge>
                        <span className="text-muted-foreground font-mono">{record.host}</span>
                        <div className="col-span-2 flex items-center gap-1">
                          <span className="text-muted-foreground truncate font-mono">
                            {record.value}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyToClipboard(record.value)}
                            className="text-muted-foreground hover:text-foreground shrink-0 max-sm:-my-3 max-sm:flex max-sm:size-11 max-sm:items-center max-sm:justify-center"
                            title="Kopiera"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!verifyStatus?.verified && (
                <Button
                  variant="outline"
                  onClick={handleManualVerify}
                  disabled={isVerifying}
                  className={"w-full " + TAP}
                >
                  {isVerifying ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-2 h-4 w-4" />
                  )}
                  Kontrollera igen
                </Button>
              )}

              {verifyStatus?.verified && (
                <div className="flex gap-2">
                  <Button className={"flex-1 " + TAP} onClick={onClose}>
                    Klar
                  </Button>
                  <Button
                    variant="outline"
                    className={TAP}
                    onClick={() =>
                      window.open(
                        `https://${selectedDomain.domain}`,
                        "_blank",
                        "noopener,noreferrer",
                      )
                    }
                  >
                    Besök <ExternalLink className="ml-1 h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </>
          )}

          {/* Footer */}
          {step === "search" && (
            <div className="flex items-center justify-between pt-1">
              <p className="text-muted-foreground text-xs">
                Kontakta <span className="font-medium">hej@sajtmaskin.se</span> för hjälp.
              </p>
              <Button variant="outline" size="sm" onClick={onClose} className={TAP}>
                Stäng
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
