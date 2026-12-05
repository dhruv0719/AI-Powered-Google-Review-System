export function PublicServiceHome() {
  return (
    <div
      data-testid="public-service-home"
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#f8fafc',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        padding: '24px',
      }}
    >
      <main
        id="main-content"
        style={{
          maxWidth: '460px',
          width: '100%',
          backgroundColor: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '14px',
          padding: '32px 24px',
          textAlign: 'center',
          boxShadow: '0 4px 12px rgba(15, 23, 42, 0.05)',
        }}
      >
        <h1
          style={{
            margin: '0 0 12px 0',
            fontSize: '20px',
            fontWeight: 700,
            color: '#0f172a',
          }}
        >
          Customer Review Assistance
        </h1>
        <p
          style={{
            margin: 0,
            fontSize: '14px',
            lineHeight: 1.6,
            color: '#475569',
          }}
        >
          Please scan the QR code provided at a participating business location to share your review experience.
        </p>
      </main>
    </div>
  );
}
