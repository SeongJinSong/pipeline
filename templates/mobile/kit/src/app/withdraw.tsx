// 회원 탈퇴: 바로 지워지고 되돌릴 수 없다 (서버 DELETE /me)
import { router } from "expo-router";
import { api } from "../lib/api";
import { useSession } from "../lib/session";
import { WithdrawScreen } from "../kit/withdraw-screen";

export default function Withdraw() {
  const { signOut } = useSession();
  return (
    <WithdrawScreen
      title="정말 떠나시나요?"
      // 이 앱이 저장하는 것에 맞게 고친다. 서버 DELETE /me 가 실제로 지우는 것과 같아야 한다
      gone={["내 계정과 로그인 연결", "내가 만든 기록"]}
      note="지운 기록은 되돌릴 수 없어요. 같은 계정으로 다시 가입하면 새로 시작해요."
      onWithdraw={async () => {
        await api("DELETE", "/me");
        await signOut();
        router.replace({ pathname: "/login", params: { bye: "1" } });
      }}
    />
  );
}
