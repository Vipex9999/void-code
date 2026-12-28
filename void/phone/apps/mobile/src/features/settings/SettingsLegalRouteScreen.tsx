import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { VOID_REPOSITORY } from "../../void/repository";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";

const REPOSITORY_URL = `https://github.com/${VOID_REPOSITORY}`;
/**
 * T3 Code's name, once: the only place of the app that says what it is built from. With a space that does not break, so
 * the check of the finished app (tools/check-phone-apk.mjs) can forbid the name everywhere else.
 */
const UPSTREAM = { product: "T3\u00a0Code", company: "T3 Tools, Inc." };

/** Void Code: who makes this app, what it is built from and what it sends. Text of its own, so it needs no website. */
export function SettingsLegalRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  return (
    <View className="flex-1 bg-sheet">
      <SheetHeader
        title={gt({ context: "legal documents page title" })`Legal`}
        accessibilityLabel={gt`Close legal document`}
        onClose={() => navigation.goBack()}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <Block title={gt`Unofficial app`}>
          {gt`Void Code is an independent project. It is not affiliated with ${{ company: UPSTREAM.company }} and not endorsed or maintained by it.`}
        </Block>
        <Block title={gt`Built from open source`}>
          {gt`This app is based on the source code of ${{ product: UPSTREAM.product }} by ${{ company: UPSTREAM.company }}, which is under the MIT License. Void Code's own parts are under the Void Code License.`}
        </Block>
        <Block title={gt`What this app sends`}>
          {gt`Your threads travel between this phone and your computer. The app sends no usage data and no crash reports.`}
          {"\n\n"}
          {gt`It asks GitHub whether a newer Void Code is out. If you sign in to ${{ service: "T3 Connect" }}, that service sees your account and which of your computers you connect to.`}
        </Block>
        <SettingsSection title={gt`On GitHub`}>
          <SettingsRow
            icon="doc.text"
            label={gt`Licenses and notices`}
            onPress={() => void tryOpenExternalUrl(`${REPOSITORY_URL}/blob/void/NOTICE`)}
          />
          <SettingsRow
            icon="info.circle"
            label={gt`Project page`}
            onPress={() => void tryOpenExternalUrl(REPOSITORY_URL)}
          />
        </SettingsSection>
      </ScrollView>
    </View>
  );
}

function Block(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <View className="gap-1.5 px-2">
      <Text accessibilityRole="header" className="text-base font-t3-bold text-foreground">
        {props.title}
      </Text>
      <Text selectable className="text-base leading-normal text-foreground-muted">
        {props.children}
      </Text>
    </View>
  );
}
