import { useState, useEffect, useRef, useCallback } from 'react';
import { X, Sparkles, MessageCircle } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { useToast } from '../../../components/ui/Toast';
import { apiRequest } from '../../../lib/api';
import { Modal } from '../../../components/ui/Modal';

interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: Date;
}

interface AiChatbotState {
  open: boolean;
  messages: AiChatMessage[];
  inputValue: string;
  isLoading: boolean;
  lastApiCall: number | null;
  cooldownMinutes: number;
}

const COOLDOWN_MINUTES = 10;
const MAX_INPUT_LENGTH = 500;
const MAX_MESSAGES = 50;

export function AiChatBot({
  boundSession,
  menu,
  onClose,
}: {
  boundSession: { restaurant: { id: string; name: string } } | null;
  // menu format from CustomerDinePage
  menu:
    | { categories: { id: string; name: string; items: any[] }[] }
    | undefined;
  onClose: () => void;
}) {
  const [state, setState] = useState<AiChatbotState>({
    open: false,
    messages: [],
    inputValue: '',
    isLoading: false,
    lastApiCall: null,
    cooldownMinutes: COOLDOWN_MINUTES,
  });

  const { notify } = useToast();

  // Close on escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setState({ ...state, open: false });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [state.open]);

  // Disable input when in cooldown
  const canSend =
    state.cooldownMinutes <= 0 && !state.isLoading && state.inputValue.trim().length > 0;

  // Send message to AI
  const sendMessage = useCallback(async (text: string) => {
    if (!canSend) return;

    const trimmed = text.trim();
    if (trimmed.length === 0) return;

    // Add user message
    const userMessage: AiChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: trimmed,
      createdAt: new Date(),
    };

    setState((prev) => ({
      ...prev,
      messages: [
        ...prev.messages.slice(-MAX_MESSAGES), // Keep max messages
        userMessage,
      ],
      inputValue: '',
      isLoading: true,
      lastApiCall: Date.now(),
      cooldownMinutes: COOLDOWN_MINUTES, // Start cooldown
    }));

    try {
      // Build menu context from the passed menu data
      let menuContext: { name: string; price: number; isAvailable: boolean; dietaryTags: string[]; allergens: string[]; prepTimeMin: number }[] = [];

      if (menu && menu.categories) {
        menu.categories.forEach((cat) => {
          cat.items.forEach((item) => {
            menuContext.push({
              name: item.name,
              price: item.price,
              isAvailable: item.isAvailable,
              dietaryTags: item.dietaryTags ?? [],
              allergens: item.allergens ?? [],
              prepTimeMin: item.prepTimeMin ?? 15,
            });
          });
        });
      }

      // Call AI chat endpoint with menu context
      const result = await apiRequest<{
        reply: string;
        conversationId: string;
        itemsReferenced: string[];
        warnings: string[];
      }>('/api/v1/customer/ai/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: trimmed,
          // Include available menu items for context
          menuItems: menuContext.length > 0 ? menuContext : undefined,
        }),
      });

      // Add AI response
      const aiMessage: AiChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: result.reply,
        createdAt: new Date(),
      };

      setState((prev) => ({
        ...prev,
        messages: [
          ...prev.messages.slice(-MAX_MESSAGES),
          aiMessage,
        ],
        isLoading: false,
        cooldownMinutes: 0,
      }));

      // Show warnings if any
      if (result.warnings && result.warnings.length > 0) {
        result.warnings.forEach((warning: string) => {
          notify({
            type: 'success',
            title: 'AI Notice',
            description: warning,
          });
        });
      }
    } catch (error: any) {
      // Add error message
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';

      setState((prev) => ({
        ...prev,
        messages: [
          ...prev.messages.slice(-MAX_MESSAGES),
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            content:
              "I'm having trouble connecting to the restaurant assistant right now. Please try again or ask our staff for help.",
            createdAt: new Date(),
          },
        ],
        isLoading: false,
        cooldownMinutes: COOLDOWN_MINUTES,
      }));

      notify({
        type: 'error',
        title: 'Error',
        description: 'Failed to get AI response. Please try again.',
      });
    }
  }, [state, notify]);

  // Auto-cooldown timer
  useEffect(() => {
    if (state.cooldownMinutes > 0 && state.lastApiCall) {
      const elapsed = Date.now() - state.lastApiCall;
      const remaining = Math.max(0, state.cooldownMinutes * 60 * 1000 - elapsed);

      const timer = setTimeout(() => {
        setState((prev) => ({
          ...prev,
          cooldownMinutes: Math.max(0, prev.cooldownMinutes - 1),
        }));
      }, remaining);

      return () => clearTimeout(timer);
    }
  }, [state.cooldownMinutes, state.lastApiCall]);

  // Input handling
  const handleInputChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setState({ ...state, inputValue: e.target.value });
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage(state.inputValue);
      } else if (e.key === 'Escape') {
        setState({ ...state, open: false });
      }
    },
    [sendMessage],
  );

  const renderChat = () => {
    return (
      <div className="fixed right-5 z-30 bottom-4 sm:bottom-6 transition-all duration-300 ${
        state.open
          ? 'bottom-[calc(6rem+env(safe-area-inset-bottom))]'
          : 'bottom-[calc(1.25rem+env(safe-area-inset-bottom))]'
      }">
        <button
          type="button"
          onClick={() => setState({ ...state, open: true })}
          aria-label="AI Restaurant Assistant"
          className={`flex items-center gap-2 rounded-full border border-antique-gold bg-cream px-4 py-2.5 text-xs font-semibold text-espresso shadow-editorial-lg transition-all hover:scale-105 focus:outline-none focus:ring-2 focus:ring-gold-text focus:ring-offset-2`}
        >
          <Sparkles className="h-4 w-4 text-gold-text" />
          <span className="hidden sm:inline">Dining Assistant</span>
        </button>

        {/* Chat Modal */}
        {state.open && (
          <Modal
            open={true}
            onClose={() => setState({ ...state, open: false })}
            title="AI Restaurant Assistant"
            subtitle="Grounded in live PostgreSQL menu & order data"
            maxWidthClass="max-w-md"
          >
            {/* Welcome message on first open */}
            {state.messages.length === 0 && !state.isLoading && (
              <p className="text-sm leading-relaxed text-walnut/60">
                Hi! Welcome to our restaurant. I'm your AI food assistant. I can help you explore our menu,
                compare dishes and find something delicious within your budget. What would you like today?
              </p>
            )}

            {/* Chat area */}
            <div className="flex-1 h-[500px] overflow-y-auto space-y-4 pb-4">
              {state.messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.role === 'user' ? 'items-end justify-end' : 'items-start justify-start'} w-full`}
                >
                  <div
                    className={`max-w-70 px-4 py-2 rounded-xl text-sm ${msg.role === 'user' ? 'bg-gold-text text-espresso' : 'bg-espresso text-text'} rounded-tl-2 ${msg.role === 'user' ? 'rounded-tr-0' : 'rounded-tr-2'}`}
                  >
                    <div className="whitespace-pre-wrap">{msg.content}</div>
                    <div className="text-[10px] text-champagne/60 mt-1">
                      {msg.createdAt.toLocaleTimeString()}
                    </div>
                  </div>
                </div>
              ))}

              {state.isLoading && (
                <div className="flex items-end justify-end w-full">
                  <div className="max-w-70 px-4 py-2 rounded-xl text-sm bg-espresso text-champagne/60 rounded-tl-2 rounded-tr-0">
                    <div className="whitespace-pre-wrap">Thinking...</div>
                  </div>
                </div>
              )}

              {state.messages.length >= MAX_MESSAGES && (
                <div className="flex items-end justify-end w-full text-xs text-champagne/50">
                  <p>Maximum conversation length reached. Start a new conversation.</p>
                </div>
              )}
            </div>

            {/* Input area */}
            <div className="p-4 border-t border-champagne/20 bg-cream">
              <textarea
                className="w-full px-4 py-3 rounded-xl text-espresso resize-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-text focus-visible:ring-offset-2 min-h-[80px] max-h-[200px]"
                value={state.inputValue}
                onChange={handleInputChange}
                onKeyDown={handleKeyDown}
                placeholder="Type your question about the menu..."
                disabled={state.isLoading || state.cooldownMinutes > 0}
                aria-label="Message AI assistant"
                rows={2}
              />
              <div className="mt-3 flex gap-2">
                {canSend && (
                  <button
                    type="button"
                    onClick={() => sendMessage(state.inputValue)}
                    disabled={!canSend}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-gold-text text-espresso text-xs font-semibold transition-colors hover:bg-gold-light/80"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Send
                  </button>
                )}
                {!canSend && state.cooldownMinutes > 0 && (
                  <span className="text-xs text-champagne/50">
                    {state.cooldownMinutes} min remaining
                  </span>
                )}
                {!canSend && state.isLoading && (
                  <span className="text-xs text-champagne/50">Sending...</span>
                )}
              </div>
            </div>
          </Modal>
        )}

        {/* Floating button when modal is closed */}
        {!state.open && (
          <button
            type="button"
            onClick={() => setState({ ...state, open: true })}
            aria-label="AI Restaurant Assistant"
            className={`flex items-center gap-2 rounded-full border border-antique-gold bg-cream px-4 py-2.5 text-xs font-semibold text-espresso shadow-editorial-lg transition-all hover:scale-105 focus:outline-none focus:ring-2 focus:ring-gold-text focus:ring-offset-2`}
          >
            <Sparkles className="h-4 w-4 text-gold-text" />
            <span className="hidden sm:inline">Dining Assistant</span>
          </button>
        )}
      </div>
    );
  };

  return state.open ? renderChat() : null;
}