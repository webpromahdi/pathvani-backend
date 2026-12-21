import CTABanner from "../components/ctabanner";
import Features from "../components/features";
import Hero from "../components/hero";


const Home = () => {
  return (
    <div className="bg-page">
      <Hero />
      <Features />

      <CTABanner />
    </div>
  );
};

export default Home;
