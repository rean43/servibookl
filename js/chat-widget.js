let chatWidgetReady;

window.ensureServibookChat = function ensureServibookChat() {
    if (typeof window.openServibookChat === 'function') return Promise.resolve(true);
    if (chatWidgetReady) return chatWidgetReady;

    chatWidgetReady = (async () => {
        try {
            if (!document.getElementById('servibookChat')) {
                const mount = document.getElementById('servibookChatMount');
                if (!mount) throw new Error('Chat widget mount point is missing.');
                const response = await fetch('includes/chat-widget.html?v=5');
                if (!response.ok) throw new Error(`Chat widget request failed (${response.status}).`);
                mount.innerHTML = await response.text();
            }
            await import('./chat.js?v=5');
            return typeof window.openServibookChat === 'function';
        } catch (error) {
            chatWidgetReady = null;
            console.error('Unable to initialize the chat widget:', error);
            return false;
        }
    })();
    return chatWidgetReady;
};

window.servibookChatReady = window.ensureServibookChat();
