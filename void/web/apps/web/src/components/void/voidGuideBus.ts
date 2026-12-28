// Void Code: opens the tour and the window "Pick features" from anywhere. Both are mounted once (VoidGuide).
export const OPEN_TOUR_EVENT = "void:open-tour";
export const OPEN_FEATURES_EVENT = "void:open-features";

export const openVoidTour = () => window.dispatchEvent(new Event(OPEN_TOUR_EVENT));
export const openVoidFeatures = () => window.dispatchEvent(new Event(OPEN_FEATURES_EVENT));
