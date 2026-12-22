import { Modal } from '../../../components/ui/Modal';
import type { BoundSession, SessionOrdersData } from '../types';
import { LiveOrderStatusView } from './LiveOrderStatusView';
import type { VerifiedStripePaymentResult } from './StripeTestCardForm';

export function TableOrdersModal({
  open,
  onClose,
  boundSession,
  sessionOrders,
  socketConnected = false,
  stripeEnabled = false,
  stripePublishableKey = null,
  sessionSettled = false,
  onCreateBillSettleIntent,
  onStripeBillVerified,
  onStripePaymentFailed,
}: {
  open: boolean;
  onClose: () => void;
  boundSession: BoundSession | null;
  sessionOrders: SessionOrdersData | null;
  socketConnected?: boolean;
  stripeEnabled?: boolean;
  stripePublishableKey?: string | null;
  sessionSettled?: boolean;
  onCreateBillSettleIntent?: (billId: string) => Promise<{
    paymentIntentId: string;
    clientSecret: string | null;
  }>;
  onStripeBillVerified?: (result: VerifiedStripePaymentResult) => Promise<void>;
  onStripePaymentFailed?: (message: string) => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Table Orders & Live Tracker"
      subtitle={boundSession ? `${boundSession.table.label} (${boundSession.table.zone})` : ''}
      maxWidthClass="max-w-xl"
    >
      <LiveOrderStatusView
        boundSession={boundSession}
        sessionOrders={sessionOrders}
        socketConnected={socketConnected}
        stripeEnabled={stripeEnabled}
        stripePublishableKey={stripePublishableKey}
        sessionSettled={sessionSettled}
        onCreateBillSettleIntent={onCreateBillSettleIntent}
        onStripeBillVerified={onStripeBillVerified}
        onStripePaymentFailed={onStripePaymentFailed}
      />
    </Modal>
  );
}
