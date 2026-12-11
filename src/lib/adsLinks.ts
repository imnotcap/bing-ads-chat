/** Deep links into the Microsoft Advertising web app (opened in the default browser). */
const BASE = 'https://ui.ads.microsoft.com/campaign/vnext';

interface Ids {
  accountId: string;
  customerId: string;
}

const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();

export const campaignLink = ({ accountId, customerId }: Ids, campaignId: string) =>
  `${BASE}/adgroups?${qs({ aid: accountId, cid: customerId, campaignId })}`;

export const adGroupLink = ({ accountId, customerId }: Ids, campaignId: string, adGroupId: string) =>
  `${BASE}/ads?${qs({ aid: accountId, cid: customerId, campaignId, adGroupId })}`;
