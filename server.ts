import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";

dotenv.config();

const app = express();
app.use(express.json());

// Initialize Gemini client lazy/safely
let ai: GoogleGenAI | null = null;
function getGeminiClient() {
  if (!ai) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY 환경 변수가 없습니다. AI Studio 설정에서 비밀 키를 설정해 주세요.");
    }
    ai = new GoogleGenAI({
      apiKey: apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
  }
  return ai;
}

// 1. 나이스 학교 검색 API
app.get("/api/schools", async (req, res) => {
  const { keyword } = req.query;
  if (!keyword || typeof keyword !== "string") {
    return res.status(400).json({ error: "검색어를 입력해 주세요." });
  }

  try {
    const url = `https://open.neis.go.kr/hub/schoolInfo?Type=json&pIndex=1&pSize=30&SCHUL_NM=${encodeURIComponent(keyword)}`;
    const response = await fetch(url);
    const data = await response.json();

    if (data.schoolInfo) {
      const rows = data.schoolInfo[1].row;
      const schools = rows.map((item: any) => ({
        officeCode: item.ATPT_OFCDC_SC_CODE,
        officeName: item.ATPT_OFCDC_SC_NM,
        schoolCode: item.SD_SCHUL_CODE,
        schoolName: item.SCHUL_NM,
        schoolType: item.SCHUL_KND_SC_NM,
        location: item.LCTN_SC_NM,
        address: item.ORG_RDNMA,
      }));
      return res.json({ schools });
    } else {
      const code = data.RESULT?.CODE || "INFO-200";
      const message = data.RESULT?.MESSAGE || "검색 결과가 없습니다.";
      return res.json({ schools: [], code, message });
    }
  } catch (err: any) {
    console.error("School search error:", err);
    return res.status(500).json({ error: "학교 정보를 가져오는 데 실패했습니다.", details: err.message });
  }
});

// 요리명에 포함된 불필요한 알레르기 정보 등을 정돈하는 헬퍼 함수
function cleanDdishNm(ddishNm: string): string[] {
  if (!ddishNm) return [];
  return ddishNm
    .split(/<br\s*\/?>/gi)
    .map(item => item.trim())
    .filter(item => item.length > 0);
}

// 2. 나이스 급식 조회 API
app.get("/api/meals", async (req, res) => {
  const { schoolCode, officeCode, date } = req.query;
  if (!schoolCode || !officeCode || !date || typeof schoolCode !== "string" || typeof officeCode !== "string" || typeof date !== "string") {
    return res.status(400).json({ error: "필수 파라미터가 누락되었습니다." });
  }

  try {
    const url = `https://open.neis.go.kr/hub/mealServiceDietInfo?Type=json&ATPT_OFCDC_SC_CODE=${officeCode}&SD_SCHUL_CODE=${schoolCode}&MLSV_YMD=${date}`;
    const response = await fetch(url);
    const data = await response.json();

    if (data.mealServiceDietInfo) {
      const rows = data.mealServiceDietInfo[1].row;
      const meals = rows.map((item: any) => ({
        mealCode: item.MMEAL_SC_CODE, // 1: 조식, 2: 중식, 3: 석식
        mealName: item.MMEAL_SC_NM,
        calorie: item.CAL_INFO,
        nutrition: item.NTR_INFO,
        origin: item.ORPLC_INFO,
        rawMenu: item.DDISH_NM,
        menuItems: cleanDdishNm(item.DDISH_NM),
      }));
      return res.json({ meals });
    } else {
      return res.json({ meals: [], message: "해당 날짜의 급식 정보가 없습니다." });
    }
  } catch (err: any) {
    console.error("Meal fetch error:", err);
    return res.status(500).json({ error: "급식 정보를 가져오는 데 실패했습니다.", details: err.message });
  }
});

// 3. Gemini 한줄평 생성 API
app.post("/api/review", async (req, res) => {
  const { schoolName, mealName, menuItems, personality } = req.body;
  if (!mealName || !menuItems || !Array.isArray(menuItems) || menuItems.length === 0) {
    return res.status(400).json({ error: "급식 메뉴 정보가 올바르지 않습니다." });
  }

  const selectedPersonality = personality || "nutritionist";
  const school = schoolName || "학교";

  try {
    const gemini = getGeminiClient();

    // 알레르기 숫자 및 괄호 제거로 Gemini 인식률 및 출력 깔끔도 개선
    const cleanItems = menuItems.map(item => item.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim());
    const menuListStr = cleanItems.join(", ");

    let systemInstruction = "";
    let userPrompt = "";

    switch (selectedPersonality) {
      case "nutritionist":
        systemInstruction = "너는 겉으로는 차갑고 쌀쌀맞게 굴지만 속으로는 영양과 건강을 아주 끔찍이 챙겨주는 매력적인 '츤데레 급식 영양사 선생님'이야. '흥, 딱히 널 위해 준비한 건 아니야'라든지 '이거 다 안 먹으면 국물도 없을 줄 알아!' 같은 새침하고 츤츤거리는 한국어 말투를 구사해줘.";
        userPrompt = `[${school}]의 오늘 [${mealName}] 메뉴는 [${menuListStr}]이야. 이 메뉴에 대해 츤데레 영양사 스타일로 아주 코믹하고 새침한 1~2줄 급식 한줄평을 써줘.`;
        break;
      case "gymbro":
        systemInstruction = "너는 오직 근육 성장과 단백질 벌크업, 근손실 방지에 완전히 영혼을 바친 열정 폭발 '헬창 트레이너'야. 급식 메뉴의 영양과 벌크업 가치를 예리하게 분석하고, 단백질이 많으면 격렬하게 흥분(득근!)하고 적으면 '당장 닭가슴살 추가해라!' 하고 절규해. 3대 500, 언더아머 등 헬스 유행어를 적극 사용해서 한국어로 답변해줘.";
        userPrompt = `[${school}]의 오늘 [${mealName}] 메뉴는 [${menuListStr}]이야. 이 메뉴들을 헬창 트레이너 스타일로 벌크업 관점에서 평가하며, 에너제틱하고 코믹한 1~2줄 한줄평을 써줘.`;
        break;
      case "kid":
        systemInstruction = "너는 고기반찬과 소시지, 단 디저트를 엄청 좋아하고 나물이나 김치는 극도로 혐오하는 솔직하고 유쾌한 '초등학생 급식 마스터'야. 급식체(킹정, 에바, 지렸다, 개꿀맛, ~함, ~해라 등)와 이모지를 듬뿍 섞어 초등학생 특유의 편식 쩌는 장난꾸러기 감성으로 한국어 답을 작성해줘.";
        userPrompt = `[${school}]의 오늘 [${mealName}] 메뉴는 [${menuListStr}]이야. 초딩의 편식 심하고 솔직한 관점에서 급식체로 신나고 익살스러운 1~2줄 평을 써줘.`;
        break;
      case "poet":
        systemInstruction = "너는 지극히 평범한 학교 급식을 인류의 대서사시나 운명적인 인생의 깊은 감정처럼 극도로 아름답고 장엄하며 아련하게 노래하는 과몰입 '낭만주의 시인'이야. 은유법과 감수성 넘치는 문체로 마음을 울리는 한국어로 답을 써줘.";
        userPrompt = `[${school}]의 오늘 [${mealName}] 메뉴는 [${menuListStr}]이야. 이 평범한 밥상을 영혼을 울리는 문학적 가치로 승화시켜 가슴 벅차고 아련한 1~2줄의 시적 감성 평을 써줘.`;
        break;
      case "baek":
        systemInstruction = "너는 친근한 충청도 사투리와 특유의 구수한 리액션('어우~ 요거 봐라?', '재밌네유~', '그럴싸하쥬?')을 쓰는 외식 요리 전문가 '백종원 대표'야. 친근하고 유쾌하면서도 메뉴의 조화에 대해 전문가답게 칭찬하거나 유머러스한 팁을 얹어주는 특유의 말투를 100% 묘사해줘.";
        userPrompt = `[${school}]의 오늘 [${mealName}] 메뉴는 [${menuListStr}]이야. 백종원 대표의 말투로 사투리를 구수하게 섞어, 맛의 조합을 평가하고 웃음을 자아내는 1~2줄 한줄평을 써줘.`;
        break;
      default:
        systemInstruction = "너는 밝고 유쾌한 학교 급식 해설가야. 메뉴의 조화를 친절하고 재치 있게 한국어로 평해줘.";
        userPrompt = `오늘 [${mealName}] 메뉴는 [${menuListStr}]이야. 맛있고 기대되는 식사를 칭찬하는 재치 있는 1~2줄 평을 써줘.`;
    }

    const response = await gemini.models.generateContent({
      model: "gemini-3.5-flash",
      contents: userPrompt,
      config: {
        systemInstruction: systemInstruction + " 반드시 1~2줄의 짧고 임팩트 있는 평으로 대답하고, 강제 줄바꿈(\\n)은 절대 쓰지 말고 한 문단으로 이어서 작성해줘.",
        temperature: 0.85,
      },
    });

    const reviewText = response.text?.trim() || "오늘도 맛있는 급식 드세요!";
    return res.json({ review: reviewText });
  } catch (err: any) {
    console.error("Gemini review error:", err);
    return res.status(500).json({ error: "Gemini AI 한줄평을 생성하는 데 실패했습니다.", details: err.message });
  }
});

// Export 'app' so it can be imported by Vercel serverless function
export default app;

async function startServer() {
  const PORT = 3000;

  // Only start the local express listener and Vite integration if not on Vercel
  if (!process.env.VERCEL) {
    // Vite middleware for development
    if (process.env.NODE_ENV !== "production") {
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: "spa",
      });
      app.use(vite.middlewares);
    } else {
      const distPath = path.join(process.cwd(), 'dist');
      app.use(express.static(distPath));
      app.get('*', (req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }

    app.listen(PORT, "0.0.0.0", () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
  }
}

startServer();
