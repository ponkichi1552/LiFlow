import { doc, setDoc } from 'firebase/firestore';

export function configureSharingPreview(environment) {
  return environment.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), 'serviceConfiguration/billing'), { enforced: false, allowPreview: true });
  });
}

export async function resetSharingCloudFixture(environment) {
  await environment.clearFirestore();
  await configureSharingPreview(environment);
}
