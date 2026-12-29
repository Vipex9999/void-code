// Void Code: opens the tour, the window "Pick features" and the welcome page from anywhere. All are mounted once
// (VoidGuide).
export const OPEN_TOUR_EVENT = "void:open-tour";
export const OPEN_FEATURES_EVENT = "void:open-features";
export const OPEN_WELCOME_EVENT = "void:open-welcome";

export const openVoidTour = () => window.dispatchEvent(new Event(OPEN_TOUR_EVENT));
export const openVoidFeatures = () => window.dispatchEvent(new Event(OPEN_FEATURES_EVENT));
export const openVoidWelcome = () => window.dispatchEvent(new Event(OPEN_WELCOME_EVENT));
