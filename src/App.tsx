import React, { lazy, Suspense, useEffect } from "react";
import {
    BrowserRouter as Router,
    Routes,
    Route,
    Navigate,
    useLocation,
} from "react-router-dom";
import { Provider } from "react-redux";
import { ThemeProvider } from "styled-components";
import { useSelector } from "react-redux";
import { Client } from "@asichain/asi-wallet-sdk";
import { store, RootState } from "store";
import { GlobalStyles } from "styles/GlobalStyles";
import { lightTheme, darkTheme } from "styles/theme";
import { Layout, Loader } from "components";
import ErrorBoundary from "components/ErrorBoundary";
import { Dashboard } from "pages/Dashboard";
import { Send } from "pages/Send";
import { Receive } from "pages/Receive";
import { Accounts } from "pages/Accounts";
import { Deploy } from "pages/Deploy";
import { Settings } from "pages/Settings";
import { KeyGenerator } from "pages/KeyGenerator";
import { Login } from "pages/Login";
import { History } from "pages/History";
import { ExistingAccountGuard } from "components/ExistingAccountGuard";
import FeedbackForm from "components/community/FeedbackForm";
import { QueryProvider } from "components/QueryProvider";
import { loadWalletsFromStorage } from "store/WalletsStore/thunks";
import { selectActiveWallet, selectSelectedAccount, selectSelectedNetwork, selectWalletsInitialLoadComplete } from "store/WalletsStore";
import { SdkClientProvider } from "sdk";
import { useAppDispatch } from "store/hooks";
import {
    sdkClientFailed,
    selectIsSdkClientReady,
    selectSdkClientError,
} from "store/SdkClient";
import { connectSdkClient } from "store/SdkClient/thunks";
import { ProtectedRoute } from "components/ProtectedRoute";
import { bridgeConfigured, bridgeDeploymentForNetwork } from "bridge/routes";
import { useBridgeActivity } from "hooks/useBridgeActivity";

// Bridge pulls in wagmi, RainbowKit and the chain SDKs. Load it only when the
// build is configured for Bridge and the user opens `/bridge`.
const BridgeRoute = lazy(() => import("pages/Bridge"));

const AppContent: React.FC = () => {
    const dispatch = useAppDispatch();
    const { darkMode } = useSelector((state: RootState) => state.theme);
    const { isAuthenticated } = useSelector((state: RootState) => state.auth);
    const isInitialLoadComplete = useSelector(selectWalletsInitialLoadComplete);
    const isSdkClientReady = useSelector(selectIsSdkClientReady);
    const sdkClientError = useSelector(selectSdkClientError);
    const wallet = useSelector(selectActiveWallet);
    const selectedAccount = useSelector(selectSelectedAccount);
    const network = useSelector(selectSelectedNetwork);
    const theme = darkMode ? darkTheme : lightTheme;
    const { pathname } = useLocation();
    const onBridgePage = pathname.toLowerCase().replace(/\/+$/, "") === "/bridge";
    const recoveryAccount = wallet?.accounts.find(({ id }) => id === selectedAccount?.id);
    const recoveryEnvironment = isAuthenticated && isSdkClientReady && isInitialLoadComplete && !onBridgePage && recoveryAccount &&
        network.nodeApiProfile === "rust" && network.nativeTokenDecimals === 18
        ? bridgeDeploymentForNetwork(network)?.environment : undefined;
    useBridgeActivity(recoveryEnvironment, recoveryAccount?.address, wallet?.id, recoveryAccount?.id, undefined, true);

    const loadWallets = async (): Promise<void> => {
        try {
            await dispatch(loadWalletsFromStorage()).unwrap();
        } catch (error: unknown) {
            console.error(
                "LOAD WALLETS FROM STORAGE ERROR: ",
                (error as Error).message,
            );
        }
    };

    useEffect(() => {
        if (!isSdkClientReady) {
            return;
        }

        loadWallets();
    }, [dispatch, isSdkClientReady]);

    if (sdkClientError) {
        return <div>{sdkClientError}</div>;
    }

    if (!isSdkClientReady || !isInitialLoadComplete) {
        return (
            <ThemeProvider theme={theme}>
                <GlobalStyles theme={theme} />
                <Loader />
            </ThemeProvider>
        );
    }

    return (
        <ThemeProvider theme={theme}>
            <GlobalStyles theme={theme} />
            <Routes>
                {/* Public route for login */}
                <Route path="/login" element={<Login />} />
                {/* Accounts page can be accessed without auth for initial setup */}
                <Route
                    path="/accounts"
                    element={
                        <ExistingAccountGuard>
                            <Layout>
                                <Accounts />
                            </Layout>
                        </ExistingAccountGuard>
                    }
                />
                {/* Protected routes */}
                <Route
                    path="/"
                    element={
                        <ProtectedRoute>
                            <Layout>
                                <Dashboard />
                            </Layout>
                        </ProtectedRoute>
                    }
                />
                <Route
                    path="/send"
                    element={
                        <ProtectedRoute>
                            <Layout>
                                <Send />
                            </Layout>
                        </ProtectedRoute>
                    }
                />
                <Route
                    path="/bridge"
                    element={
                        bridgeConfigured ? (
                            <ProtectedRoute>
                                <Layout>
                                    <ErrorBoundary>
                                        <Suspense fallback={<Loader />}>
                                            <BridgeRoute />
                                        </Suspense>
                                    </ErrorBoundary>
                                </Layout>
                            </ProtectedRoute>
                        ) : (
                            <Navigate
                                to={isAuthenticated ? "/" : "/login"}
                                replace
                            />
                        )
                    }
                />

                <Route
                    path="/receive"
                    element={
                        <ProtectedRoute>
                            <Layout>
                                <Receive />
                            </Layout>
                        </ProtectedRoute>
                    }
                />
                <Route
                    path="/history"
                    element={
                        <ProtectedRoute>
                            <Layout>
                                <History />
                            </Layout>
                        </ProtectedRoute>
                    }
                />
                <Route
                    path="/deploy"
                    element={
                        <ProtectedRoute>
                            <Layout>
                                <Deploy />
                            </Layout>
                        </ProtectedRoute>
                    }
                />
                <Route
                    path="/settings"
                    element={
                        <ProtectedRoute>
                            <Layout>
                                <Settings />
                            </Layout>
                        </ProtectedRoute>
                    }
                />
                <Route
                    path="/keys"
                    element={
                        <ProtectedRoute>
                            <Layout>
                                <KeyGenerator />
                            </Layout>
                        </ProtectedRoute>
                    }
                />
                <Route
                    path="*"
                    element={
                        <Navigate
                            to={isAuthenticated ? "/" : "/login"}
                            replace
                        />
                    }
                />
            </Routes>
            <FeedbackForm />
        </ThemeProvider>
    );
};

const handleSdkClientReady = (client: Client): void => {
    store.dispatch(connectSdkClient(client));
};

const handleSdkClientError = (message: string): void => {
    store.dispatch(sdkClientFailed(message));
};

const App: React.FC = () => {
    return (
        <Provider store={store}>
            <Router
                future={{
                    v7_startTransition: true,
                    v7_relativeSplatPath: true,
                }}
            >
                <QueryProvider>
                    <SdkClientProvider
                        onReady={handleSdkClientReady}
                        onError={handleSdkClientError}
                    >
                        <AppContent />
                    </SdkClientProvider>
                </QueryProvider>
            </Router>
        </Provider>
    );
};

export default App;
